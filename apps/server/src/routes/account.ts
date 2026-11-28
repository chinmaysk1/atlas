// Account: change password, list and sign out devices.
import { and, eq, ne } from 'drizzle-orm';
import type { Hono } from 'hono';
import { deleteCookie } from 'hono/cookie';
import { AtlasError, sessions, users, type SessionInfo as ApiSession } from '@atlas/core';
import type { Config } from '../config';
import { hashPassword, verifyPassword } from '../crypto';
import type { Db } from '../db';
import { clearFailures, lockedFor, recordFailure } from '../throttle';
import type { Env } from '../types';
import { register, type Guards } from './register';

export function accountRoutes(api: Hono<Env>, guards: Guards, db: Db, config: Config, cookieName: string) {
  register(api, guards, 'changePassword', async (c, { body }) => {
    const s = c.get('session')!;
    const key = `pw:${s.user.id}`;
    const wait = await lockedFor(db, [key]);
    if (wait) {
      c.header('Retry-After', String(wait));
      throw new AtlasError('locked', 429, 'Too many attempts. Try again later.');
    }
    const [u] = await db.select().from(users).where(eq(users.id, s.user.id));
    if (!u || !(await verifyPassword(u.passwordHash, body.currentPassword))) {
      await recordFailure(db, key, 5);
      throw new AtlasError('invalid_credentials', 403, 'Your current password is not right');
    }
    await clearFailures(db, key);
    const passwordHash = await hashPassword(body.newPassword);
    await db.transaction(async (tx) => {
      await tx.update(users).set({ passwordHash }).where(eq(users.id, u.id));
      // every other device has to sign in again with the new password
      await tx.delete(sessions).where(and(eq(sessions.userId, u.id), ne(sessions.id, s.id)));
    });
    return { ok: true as const };
  });

  register(api, guards, 'listSessions', async (c) => {
    const s = c.get('session')!;
    const rows = await db.select().from(sessions).where(eq(sessions.userId, s.user.id));
    const out: ApiSession[] = rows
      .sort((a, b) => b.lastSeenAt.getTime() - a.lastSeenAt.getTime())
      .map((r) => ({
        id: r.id,
        userAgent: r.userAgent,
        createdAt: r.createdAt.toISOString(),
        lastSeenAt: r.lastSeenAt.toISOString(),
        current: r.id === s.id,
      }));
    return { sessions: out };
  });

  register(api, guards, 'deleteSession', async (c, { params }) => {
    const s = c.get('session')!;
    const gone = await db
      .delete(sessions)
      .where(and(eq(sessions.id, params.id), eq(sessions.userId, s.user.id)))
      .returning({ id: sessions.id });
    if (!gone.length) throw new AtlasError('not_found', 404, 'That device is not signed in');
    if (params.id === s.id) deleteCookie(c, cookieName, { path: '/', secure: config.cookieSecure });
    return { ok: true as const };
  });
}
