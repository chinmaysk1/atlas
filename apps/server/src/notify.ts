// A plain web push to every subscribed device (suggestion rules: "3 changes to review", "Rules proposal revised").
// Reminders have their own sender with retries and the ledger (reminders/scheduler.ts); these are best effort.
import { eq } from 'drizzle-orm';
import { pushSubscriptions } from '@atlas/core';
import type { Db } from './db';
import type { PushPayload, PushSender } from './reminders/types';

export async function pushToAll(db: Db, push: PushSender, payload: PushPayload): Promise<{ sent: number; failed: number }> {
  const subs = await db.select().from(pushSubscriptions);
  const out = { sent: 0, failed: 0 };
  for (const sub of subs) {
    const r = await push.send(sub, payload, { ttlSeconds: 6 * 3600, topic: payload.tag.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || 'atlas' });
    if (r.kind === 'ok') {
      out.sent++;
      await db.update(pushSubscriptions).set({ lastOkAt: new Date(), lastError: null, failCount: 0 }).where(eq(pushSubscriptions.id, sub.id));
    } else if (r.kind === 'gone') {
      await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, sub.id));
    } else {
      out.failed++;
      await db.update(pushSubscriptions).set({ lastError: r.error }).where(eq(pushSubscriptions.id, sub.id));
    }
  }
  return out;
}
