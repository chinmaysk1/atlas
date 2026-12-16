// The service worker's notification handlers, run in a sandbox with a fake `self` (REMINDERS S2).
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { itemFromSearch } from './itemLink';

type Handler = (event: Record<string, unknown>) => void;

function loadWorker(opts: { clients?: { url: string; focus?: () => Promise<void>; messages?: unknown[] }[]; fetchImpl?: (u: string, i?: RequestInit) => Promise<unknown> } = {}) {
  const handlers = new Map<string, Handler>();
  const shown: { title: string; options: Record<string, unknown> }[] = [];
  const opened: string[] = [];
  const subscribed: { options: Record<string, unknown> }[] = [];
  const calls: { url: string; init?: RequestInit }[] = [];
  const clients = (opts.clients ?? []).map((c) => ({
    url: c.url,
    focused: false,
    messages: [] as unknown[],
    focus: async function (this: { focused: boolean }) {
      this.focused = true;
    },
    postMessage(m: unknown) {
      this.messages.push(m);
    },
  }));
  const self = {
    location: { origin: 'https://atlas.example.test' },
    addEventListener: (type: string, fn: Handler) => handlers.set(type, fn),
    skipWaiting: async () => undefined,
    clients: { matchAll: async () => clients, openWindow: async (u: string) => void opened.push(u), claim: async () => undefined },
    registration: {
      showNotification: async (title: string, options: Record<string, unknown>) => void shown.push({ title, options }),
      pushManager: { subscribe: async (options: Record<string, unknown>) => (subscribed.push({ options }), { toJSON: () => ({ endpoint: 'https://push.example.test/new', keys: { p256dh: 'p', auth: 'a' } }) }) },
    },
  };
  const fetch = async (u: string, init?: RequestInit) => {
    calls.push({ url: u, init });
    if (opts.fetchImpl) return opts.fetchImpl(u, init);
    return { json: async () => (u === '/api/push/key' ? { publicKey: 'BAAA' } : { csrfToken: 'csrf1' }) };
  };
  runInNewContext(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), { self, caches: {}, fetch, atob, Uint8Array, URL, Response, Promise, console });
  const fire = async (type: string, event: Record<string, unknown>) => {
    let waited: Promise<unknown> | undefined;
    handlers.get(type)!({ ...event, waitUntil: (p: Promise<unknown>) => (waited = p) });
    await waited;
  };
  return { fire, shown, opened, clients, subscribed, calls, has: (t: string) => handlers.has(t) };
}

const pushEvent = (data: unknown, text?: string) => ({ data: { json: () => (data instanceof Error ? (() => { throw data; })() : data), text: () => text ?? '' } });

describe('service worker notifications', () => {
  it('has the three handlers', () => {
    const w = loadWorker();
    expect(w.has('push') && w.has('notificationclick') && w.has('pushsubscriptionchange')).toBe(true);
  });

  it('shows the notification a reminder push describes (tag replaces the older one)', async () => {
    const w = loadWorker();
    await w.fire('push', pushEvent({ title: 'Hand in lab', body: 'Due today 5:00 PM · Spotter', tag: 'abc', url: '/?item=abc', nodeId: 'abc' }));
    expect(w.shown).toHaveLength(1);
    expect(w.shown[0]).toMatchObject({ title: 'Hand in lab', options: { body: 'Due today 5:00 PM · Spotter', tag: 'abc', renotify: true, data: { url: '/?item=abc', nodeId: 'abc' } } });
  });

  it('ALWAYS shows a notification, even for an empty, broken or odd payload (iOS drops silent pushes)', async () => {
    for (const ev of [{ data: null }, pushEvent(new Error('bad json'), 'plain words'), pushEvent({}), pushEvent({ title: 5, body: { x: 1 }, url: 7 }), pushEvent(null as unknown as object)]) {
      const w = loadWorker();
      await w.fire('push', ev as Record<string, unknown>);
      expect(w.shown).toHaveLength(1);
      expect(typeof w.shown[0]!.title).toBe('string');
      expect(w.shown[0]!.title.length).toBeGreaterThan(0);
    }
    const w = loadWorker();
    await w.fire('push', pushEvent(new Error('bad json'), 'plain words'));
    expect(w.shown[0]!.options.body).toBe('plain words');
  });

  it('a tap focuses an open Atlas window and tells it which item to open', async () => {
    const w = loadWorker({ clients: [{ url: 'https://other.example/' }, { url: 'https://atlas.example.test/' }] });
    const closed: boolean[] = [];
    await w.fire('notificationclick', { notification: { close: () => closed.push(true), data: { url: '/?item=abc', nodeId: 'abc' } } });
    expect(closed).toEqual([true]);
    expect(w.opened).toEqual([]);
    expect(w.clients[1]!.focused).toBe(true);
    expect(w.clients[1]!.messages).toEqual([{ type: 'atlas-open', item: 'abc' }]);
    expect(w.clients[0]!.messages).toEqual([]);
  });

  it('a tap with the app closed opens /?item=<id>', async () => {
    const w = loadWorker();
    await w.fire('notificationclick', { notification: { close: () => undefined, data: { url: '/?item=abc', nodeId: 'abc' } } });
    expect(w.opened).toEqual(['https://atlas.example.test/?item=abc']);
  });

  it('a tap never opens another site', async () => {
    const w = loadWorker();
    await w.fire('notificationclick', { notification: { close: () => undefined, data: { url: 'https://evil.example/x', nodeId: null } } });
    expect(w.opened).toEqual([]);
  });

  it('a window that refuses focus still gets the message', async () => {
    const w = loadWorker({ clients: [{ url: 'https://atlas.example.test/' }] });
    w.clients[0]!.focus = async () => {
      throw new Error('not allowed');
    };
    await w.fire('notificationclick', { notification: { close: () => undefined, data: { url: '/?item=abc', nodeId: 'abc' } } });
    expect(w.clients[0]!.messages).toHaveLength(1);
  });

  it('subscribes again with the server key when the browser replaces the subscription', async () => {
    const w = loadWorker();
    await w.fire('pushsubscriptionchange', {});
    expect(w.subscribed).toHaveLength(1);
    expect(w.subscribed[0]!.options).toMatchObject({ userVisibleOnly: true });
    const post = w.calls.find((c) => c.url === '/api/push/subscriptions')!;
    expect(post.init).toMatchObject({ method: 'POST', headers: { 'x-csrf-token': 'csrf1' } });
    expect(JSON.parse(post.init!.body as string).endpoint).toBe('https://push.example.test/new');
  });

  it('a failure while re-subscribing is swallowed', async () => {
    const w = loadWorker({ fetchImpl: async () => Promise.reject(new Error('offline')) });
    await expect(w.fire('pushsubscriptionchange', {})).resolves.toBeUndefined();
  });
});

describe('opening an item from the address', () => {
  it('reads a valid ?item= id and nothing else', () => {
    expect(itemFromSearch('?item=0b1b8f5e-7d31-4f6e-9c52-3f9a4b2e1d70')).toBe('0b1b8f5e-7d31-4f6e-9c52-3f9a4b2e1d70');
    expect(itemFromSearch('?x=1&item=0b1b8f5e-7d31-4f6e-9c52-3f9a4b2e1d70')).toBe('0b1b8f5e-7d31-4f6e-9c52-3f9a4b2e1d70');
    expect(itemFromSearch('')).toBeNull();
    expect(itemFromSearch('?item=')).toBeNull();
    expect(itemFromSearch('?item=<script>')).toBeNull();
    expect(itemFromSearch('?item=123')).toBeNull();
  });
});
