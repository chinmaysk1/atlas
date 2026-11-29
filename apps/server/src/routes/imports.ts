import type { Context, Hono } from 'hono';
import { AtlasError, IMPORT_REQUEST_BYTES, routes, type Services, type TokenPrincipal } from '@atlas/core';
import type { Db } from '../db';
import { LIMITS, lockedFor, recordFailure } from '../throttle';
import type { Ctx, Env } from '../types';
import { register, type Guards } from './register';

async function boundedJson(c: Ctx) {
  const tooLarge = () => new AtlasError('too_large', 413, 'The import request is over 256 KB');
  if (Number(c.req.header('content-length')) > IMPORT_REQUEST_BYTES) throw tooLarge();
  const reader = c.req.raw.body?.getReader();
  if (!reader) throw new AtlasError('invalid_json', 400, 'A JSON body is required');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > IMPORT_REQUEST_BYTES) {
        void reader.cancel().catch(() => {});
        throw tooLarge();
      }
      chunks.push(chunk.value);
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))) as unknown;
  } catch (error) {
    if (error instanceof AtlasError) throw error;
    throw new AtlasError('invalid_json', 400, 'The request body is not valid JSON');
  } finally {
    reader.releaseLock();
  }
}

export function importRoutes(api: Hono<Env>, guards: Guards, svc: Services, db: Db, clientIp: (c: Context) => string) {
  register(api, guards, 'importStatus', () => svc.imports.status());

  function bearer(scope: 'import' | 'runner', handle: (c: Ctx, who: TokenPrincipal) => Promise<Response>) {
    return async (c: Ctx) => {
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
      if (scope === 'import' ? who.scope !== 'import' : !['propose', 'full'].includes(who.scope)) {
        return c.json({ error: 'forbidden' }, 403);
      }
      return handle(c, who);
    };
  }

  const upload = routes.importUpload;
  api.post(upload.path, bearer('import', async (c) => {
    const { excerpts } = upload.body.parse(await boundedJson(c));
    return c.json(await svc.imports.ingest(excerpts));
  }));
  const sessions = routes.importSessions;
  api.post(sessions.path, bearer('import', async (c) => {
    const body = sessions.body.parse(await boundedJson(c));
    return c.json(await svc.imports.ingestSessions(body.sessions));
  }));
  const claim = routes.importClaim;
  api.post(claim.path, bearer('runner', async (c, who) => {
    const { limit } = claim.body.parse(await boundedJson(c));
    return c.json(await svc.imports.claim(who, limit));
  }));
  const ack = routes.importAck;
  api.post(ack.path, bearer('runner', async (c, who) => {
    const { claimId, candidates } = ack.body.parse(await boundedJson(c));
    return c.json(await svc.imports.ack(who, claimId, candidates));
  }));
  const release = routes.importRelease;
  api.post(release.path, bearer('runner', async (c, who) => {
    const { claimId } = release.body.parse(await boundedJson(c));
    return c.json(await svc.imports.release(who, claimId));
  }));
}
