// GET /api/events: Server-Sent Events. Every change a service makes is pushed as it commits, carrying
// the full changed row. `Last-Event-ID` resumes after a drop (or sends `resync` if too much was missed).
import type { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { EventBus, SseEvent } from '@atlas/core';
import type { Env } from '../types';
import type { Guards } from './register';

const PING_MS = 25_000;

export function eventRoutes(api: Hono<Env>, guards: Guards, bus: EventBus) {
  api.get('/events', guards.requireAuth, (c) => {
    c.header('X-Accel-Buffering', 'no');
    const last = Number(c.req.header('last-event-id') ?? c.req.query('lastEventId') ?? NaN);
    return streamSSE(c, async (stream) => {
      let sent = Number.isFinite(last) ? last : -1;
      let ready = false;
      const pending: SseEvent[] = [];
      const send = async (e: SseEvent) => {
        if (e.type !== 'hello' && e.type !== 'resync') {
          if (e.seq <= sent) return;
          sent = e.seq;
        }
        await stream.writeSSE({ id: String(e.seq), event: e.type, data: JSON.stringify(e) });
      };
      const unsub = bus.subscribe((e) => {
        if (!ready) pending.push(e);
        else void send(e).catch(() => undefined);
      });
      let done!: () => void;
      const closed = new Promise<void>((r) => (done = r));
      stream.onAbort(() => {
        unsub();
        done();
      });

      const now = () => new Date().toISOString();
      if (Number.isFinite(last)) {
        const missed = bus.since(last);
        if (missed === null) await send({ type: 'resync', seq: bus.seq, at: now(), actor: 'server' });
        else for (const e of missed) await send(e);
      }
      await send({ type: 'hello', seq: bus.seq, at: now(), actor: 'server' });
      ready = true;
      for (const e of pending.splice(0)) await send(e);

      const timer = setInterval(() => {
        void stream.write(': ping\n\n').catch(() => done());
      }, PING_MS);
      await closed;
      clearInterval(timer);
    });
  });
}
