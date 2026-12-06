// AI mode routes (session auth; writes need the CSRF token like the rest of /api). See ask/hub.ts.
//   POST   /api/ask              ask (new thread, or a follow-up with threadId)
//   POST   /api/ask/:id/cancel   stop the answer being written
//   DELETE /api/ask/:id          end the thread
//   GET    /api/ask/:id/stream   SSE: snapshot, then text deltas / steps / done / error
import type { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { AtlasError, type AskEvent } from '@atlas/core';
import type { AskHub } from '../ask/hub';
import type { Env } from '../types';
import { reply, register, type Guards } from './register';

const PING_MS = 20_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function askRoutes(api: Hono<Env>, guards: Guards, hub: AskHub) {
  register(api, guards, 'askSend', async (_c, { body }) => reply(await hub.send(body), 201));
  register(api, guards, 'askCancel', async (_c, { params }) => {
    if (!hub.cancel(params.id)) throw new AtlasError('thread_gone', 404, 'This conversation has ended.');
    return { ok: true as const };
  });
  register(api, guards, 'askEnd', async (_c, { params }) => {
    hub.end(params.id);
    return { ok: true as const };
  });

  api.get('/ask/:id/stream', guards.requireAuth, (c) => {
    const id = c.req.param('id');
    if (!UUID.test(id) || !hub.has(id)) return c.json({ error: 'thread_gone', message: 'This conversation has ended.' }, 404);
    c.header('X-Accel-Buffering', 'no');
    const lastRaw = c.req.header('last-event-id');
    const last = lastRaw !== undefined && /^\d+$/.test(lastRaw) ? Number(lastRaw) : null;
    return streamSSE(c, async (stream) => {
      let done!: () => void;
      const closed = new Promise<void>((r) => (done = r));
      // writes go out in order, one at a time
      let chain = Promise.resolve();
      const send = (e: AskEvent) => {
        chain = chain.then(() => stream.writeSSE({ id: String(e.seq), event: e.type, data: JSON.stringify(e) })).catch(() => done());
      };
      const unsub = hub.subscribe(id, last, { send, close: () => void chain.then(() => done()) });
      if (!unsub) return;
      stream.onAbort(() => done());
      const timer = setInterval(() => {
        chain = chain.then(() => stream.write(': ping\n\n')).then(() => undefined).catch(() => done());
      }, PING_MS);
      await closed;
      clearInterval(timer);
      unsub();
    });
  });
}
