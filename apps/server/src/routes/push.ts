// Web push: the public key, this browser's subscription, and a test notification (REMINDERS S2).
import { eq } from 'drizzle-orm';
import type { Hono } from 'hono';
import { AtlasError, pushSubscriptions, type PushSubscriptionInfo } from '@atlas/core';
import type { Db } from '../db';
import type { EmailSender, PushSender } from '../reminders/types';
import type { Env } from '../types';
import { register, reply, type Guards } from './register';

/** "iPhone", "Firefox on Windows" from a user-agent string. */
export function deviceLabel(ua: string | undefined | null): string {
  if (!ua) return 'Browser';
  const os = /iPhone|iPad/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : '';
  if (os === 'iPhone') return /iPad/.test(ua) ? 'iPad' : 'iPhone';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  return os ? `${browser} on ${os}` : browser;
}

const info = (r: typeof pushSubscriptions.$inferSelect): PushSubscriptionInfo => ({
  id: r.id,
  endpoint: r.endpoint,
  label: r.label,
  createdAt: r.createdAt.toISOString(),
  lastOkAt: r.lastOkAt ? r.lastOkAt.toISOString() : null,
  lastError: r.lastError,
  failCount: r.failCount,
});

/** Push services are public hosts: no IP literals or local names (the server would be asked to call them). */
function checkEndpoint(endpoint: string) {
  const host = new URL(endpoint).hostname.toLowerCase();
  const ip = /^[\d.]+$/.test(host) || host.includes(':') || host.startsWith('[');
  if (ip || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal') || !host.includes('.')) {
    throw new AtlasError('invalid', 400, 'That is not a push service address');
  }
}

export function pushRoutes(api: Hono<Env>, guards: Guards, db: Db, push: PushSender, email: EmailSender | null) {
  register(api, guards, 'getPushKey', async () => ({ publicKey: push.publicKey }));

  register(api, guards, 'getBackupEmail', async () => ({ address: email?.to ?? null }));

  register(api, guards, 'listPushSubscriptions', async () => {
    const rows = await db.select().from(pushSubscriptions);
    return { subscriptions: rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()).map(info) };
  });

  register(api, guards, 'savePushSubscription', async (c, { body }) => {
    checkEndpoint(body.endpoint);
    const label = body.label || deviceLabel(c.req.header('user-agent'));
    const [row] = await db
      .insert(pushSubscriptions)
      .values({ endpoint: body.endpoint, p256dh: body.keys.p256dh, auth: body.keys.auth, label })
      .onConflictDoUpdate({
        target: pushSubscriptions.endpoint,
        set: { p256dh: body.keys.p256dh, auth: body.keys.auth, label, failCount: 0, lastError: null },
      })
      .returning();
    return reply(info(row!), 201);
  });

  register(api, guards, 'deletePushSubscription', async (_c, { params }) => {
    const gone = await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, params.id)).returning({ id: pushSubscriptions.id });
    if (!gone.length) throw new AtlasError('not_found', 404, 'That device is not subscribed');
    return { ok: true as const };
  });

  register(api, guards, 'pushTest', async (_c, { body }) => {
    const subs = body.endpoint ? await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, body.endpoint)) : await db.select().from(pushSubscriptions);
    if (!subs.length) throw new AtlasError('not_subscribed', 404, body.endpoint ? 'This device is not subscribed' : 'No device has notifications on');
    const out = { sent: 0, failed: 0, removed: 0, error: null as string | null };
    for (const sub of subs) {
      const r = await push.send(sub, { title: 'Atlas', body: 'Test notification. Reminders will arrive like this.', tag: 'atlas-test', url: '/', test: true }, { ttlSeconds: 600, topic: 'atlas-test' });
      if (r.kind === 'ok') {
        out.sent++;
        await db.update(pushSubscriptions).set({ lastOkAt: new Date(), lastError: null, failCount: 0 }).where(eq(pushSubscriptions.id, sub.id));
      } else if (r.kind === 'gone') {
        out.removed++;
        await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, sub.id));
      } else {
        out.failed++;
        out.error ??= r.error;
        await db.update(pushSubscriptions).set({ lastError: r.error }).where(eq(pushSubscriptions.id, sub.id));
      }
    }
    return out;
  });
}
