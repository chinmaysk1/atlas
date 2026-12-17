// SUGGESTION TUNING routes (docs/TUNING-NOTES.md):
//   GET  /api/rules                            the active rules, the version history, the proposal waiting
//   PUT  /api/rules                            edit the rules by hand (a new version)
//   POST /api/rules/revert                     make an older version's rules the next version
//   POST /api/suggestions/:id/messages         Propose: tell the tuner what to change in a rules proposal
//   POST /api/suggestions/:id/revision/retry   queue the same message again after "could not revise"
//   GET  /api/tune/queue                       runner only (Bearer token): is a Propose message waiting?
import type { Context, Hono } from 'hono';
import { routes, type Services } from '@atlas/core';
import type { Db } from '../db';
import { LIMITS, lockedFor, recordFailure } from '../throttle';
import type { Ctx, Env } from '../types';
import { register, type Guards } from './register';

export function rulesRoutes(api: Hono<Env>, guards: Guards, svc: Services, db: Db, clientIp: (c: Context) => string, kick: (job: string) => void) {
  register(api, guards, 'getRules', () => svc.rules.state());
  register(api, guards, 'putRules', (_c, { body }) => svc.rules.put(body));
  register(api, guards, 'revertRules', (_c, { body }) => svc.rules.revert(body.version));
  register(api, guards, 'sendSuggestionMessage', async (_c, { params, body }) => {
    const s = await svc.tuning.sendMessage(params.id, body.body);
    kick('tune-revise');
    return s;
  });
  register(api, guards, 'retrySuggestionRevision', async (_c, { params }) => {
    const s = await svc.tuning.retry(params.id);
    kick('tune-revise');
    return s;
  });

  api.get(routes.tuneQueue.path, async (c: Ctx) => {
    const key = `import:${clientIp(c)}`;
    const wait = await lockedFor(db, [key]);
    if (wait) {
      c.header('Retry-After', String(wait));
      return c.json({ error: 'locked', retryAfter: wait }, 429);
    }
    const secret = /^Bearer\s+(\S+)$/i.exec(c.req.header('authorization') ?? '')?.[1];
    const who = secret ? await svc.tokens.authenticate(secret) : null;
    if (!who) {
      if (secret) await recordFailure(db, key, LIMITS.mcp);
      c.header('WWW-Authenticate', 'Bearer realm="atlas"');
      return c.json({ error: 'unauthorized' }, 401);
    }
    if (!['propose', 'full'].includes(who.scope)) return c.json({ error: 'forbidden' }, 403);
    return c.json(await svc.tuning.queue(who.name));
  });
}
