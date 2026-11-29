// GET /agent-files/:id: the bytes of an attachment for the agent runner (the describe job). Bearer token
// only (never the session cookie), same throttling as /mcp. It lives outside /api so the session guards
// and the CSRF rules do not apply, and it sends the same headers as the browser route.
import type { Context } from 'hono';
import type { Services } from '@atlas/core';
import type { Config } from '../config';
import type { Db } from '../db';
import { lockedFor, LIMITS, recordFailure } from '../throttle';
import { serveFile } from '../files/store';

export function agentFileRoute(deps: { db: Db; svc: Services; config: Config; clientIp: (c: Context) => string }) {
  const { db, svc, config, clientIp } = deps;
  return async (c: Context) => {
    const key = `mcp:${clientIp(c)}`;
    const wait = await lockedFor(db, [key]);
    if (wait) {
      c.header('Retry-After', String(wait));
      return c.json({ error: 'locked', retryAfter: wait }, 429);
    }
    const given = /^Bearer\s+(\S+)$/i.exec(c.req.header('authorization') ?? '')?.[1];
    const who = given ? await svc.tokens.authenticate(given) : null;
    if (!who) {
      if (given) await recordFailure(db, key, LIMITS.mcp);
      c.header('WWW-Authenticate', 'Bearer realm="atlas"');
      return c.json({ error: 'unauthorized', message: 'Send Authorization: Bearer <token>' }, 401);
    }
    if (who.scope === 'import') return c.json({ error: 'forbidden' }, 403);
    const id = c.req.param('id') ?? '';
    if (!/^[0-9a-f-]{36}$/.test(id)) return c.json({ error: 'not_found' }, 404);
    const row = await svc.attachments.getStored(id).catch(() => null);
    if (!row || row.deletedAt) return c.json({ error: 'not_found' }, 404);
    return serveFile(c, config.dataDir, row, true);
  };
}
