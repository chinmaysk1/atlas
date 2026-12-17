// REMINDERS S2 e2e helpers: a stand-in for the browser's push machinery (Chromium cannot reach Google's push
// service from a test, and nothing here may send a real push), and a way to read what the fake push driver got.
import { readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type A = any;

const dataDir = process.env.ATLAS_E2E_DATA ?? join(tmpdir(), 'atlas-e2e-data');

export const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

/** What the fake push driver has been asked to send, oldest first. */
export function fakePushes(): { endpoint: string; payload: { title: string; body: string; test?: boolean } }[] {
  const file = join(dataDir, 'fake-push.jsonl');
  return existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
}

/**
 * Installs, before the page loads, a Notification permission that answers `permission` when asked, a PushManager
 * that remembers one subscription, and a log of the order things happened in (`window.__push.log`).
 * `standalone` makes the page believe it was opened from the Home Screen; `email` is the backup address the server
 * would give (nothing is ever mailed). Playwright's WebKit has no push at all: it gets empty stand-ins first.
 */
export async function mockPush(page: Page, opts: { permission?: 'granted' | 'denied' | 'default'; ask?: 'granted' | 'denied'; standalone?: boolean; id?: string; email?: string } = {}) {
  await page.addInitScript(
    ({ permission, ask, standalone, id, email }) => {
      const w = window as A;
      w.Notification ??= class {};
      if (!w.PushManager) {
        w.PushManager = class {};
        const pm = new w.PushManager();
        Object.defineProperty(ServiceWorkerRegistration.prototype, 'pushManager', { get: () => pm, configurable: true });
      }
      w.__push = { permission, log: [] as string[], sub: null as A, requests: 0 };
      Object.defineProperty(Notification, 'permission', { get: () => w.__push.permission, configurable: true });
      Notification.requestPermission = async () => {
        w.__push.requests++;
        w.__push.log.push('permission');
        w.__push.permission = ask;
        return ask;
      };
      const origFetch = window.fetch.bind(window);
      window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (email && url.includes('/api/push/email')) return Promise.resolve(Response.json({ address: email }));
        if (url.includes('/api/push/key')) w.__push.log.push('key');
        if (url.includes('/api/push/subscriptions') && init?.method === 'POST') w.__push.log.push('save');
        return origFetch(input, init);
      };
      const mk = (applicationServerKey: ArrayBuffer) => {
        const endpoint = `https://push.example.test/e2e/${id}`;
        // like a real browser, the subscription outlives a reload
        sessionStorage.setItem('__pushSub', JSON.stringify({ endpoint, key: Array.from(new Uint8Array(applicationServerKey)) }));
        return {
          endpoint,
          options: { applicationServerKey },
          toJSON: () => ({ endpoint, keys: { p256dh: 'BPublicKeyForTests', auth: 'authsecretforte' } }),
          unsubscribe: async () => {
            w.__push.sub = null;
            sessionStorage.removeItem('__pushSub');
            w.__push.log.push('unsubscribe');
            return true;
          },
        };
      };
      const saved = sessionStorage.getItem('__pushSub');
      if (saved) w.__push.sub = mk(new Uint8Array(JSON.parse(saved).key).buffer);
      PushManager.prototype.getSubscription = async () => w.__push.sub;
      PushManager.prototype.subscribe = async (o?: PushSubscriptionOptionsInit) => {
        w.__push.log.push('subscribe');
        w.__push.subscribeOptions = { userVisibleOnly: o?.userVisibleOnly, keyBytes: (o?.applicationServerKey as Uint8Array | undefined)?.byteLength };
        const key = o?.applicationServerKey as Uint8Array;
        w.__push.sub = mk(key.buffer.slice(key.byteOffset, key.byteOffset + key.byteLength) as ArrayBuffer);
        return w.__push.sub;
      };
      if (standalone) Object.defineProperty(navigator, 'standalone', { get: () => true, configurable: true });
    },
    { permission: opts.permission ?? 'default', ask: opts.ask ?? 'granted', standalone: !!opts.standalone, id: opts.id ?? 'device-1', email: opts.email },
  );
}

export const pushLog = (page: Page): Promise<string[]> => page.evaluate(() => (window as A).__push.log);
