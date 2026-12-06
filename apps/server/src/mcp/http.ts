// POST /mcp: MCP over Streamable HTTP, stateless (one server per request, JSON replies). That is the
// simplest mode and works with Claude Code and Codex. Only `Authorization: Bearer <token>` is accepted;
// the session cookie is never read here. Failed tokens are throttled per client address.
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { Context } from 'hono';
import { join } from 'node:path';
import type { Services, TokenPrincipal } from '@atlas/core';
import type { Config } from '../config';
import type { Db } from '../db';
import { lockedFor, LIMITS, recordFailure } from '../throttle';
import { createMcpServer } from './tools';

const MAX_BODY = 30 * 1024 * 1024; // a base64 glb + preview

export function mcpHandler(deps: {
  db: Db;
  svc: Services;
  config: Config;
  clientIp: (c: Context) => string;
  /** Short-lived tokens that are not in the tokens table (AI mode runs). */
  extraAuth?: (raw: string) => TokenPrincipal | null;
}) {
  const { db, svc, config, clientIp } = deps;
  const assetsDir = join(config.dataDir, 'assets');
  return async (c: Context) => {
    if (c.req.method !== 'POST') {
      c.header('Allow', 'POST');
      return c.json({ error: 'method_not_allowed', message: 'Use POST (stateless Streamable HTTP)' }, 405);
    }
    const key = `mcp:${clientIp(c)}`;
    const wait = await lockedFor(db, [key]);
    if (wait) {
      c.header('Retry-After', String(wait));
      return c.json({ error: 'locked', retryAfter: wait }, 429);
    }
    const given = /^Bearer\s+(\S+)$/i.exec(c.req.header('authorization') ?? '')?.[1];
    const who = given ? (deps.extraAuth?.(given) ?? (await svc.tokens.authenticate(given))) : null;
    if (!who) {
      if (given) await recordFailure(db, key, LIMITS.mcp); // only real wrong tokens count, not a missing header
      c.header('WWW-Authenticate', 'Bearer realm="atlas"');
      return c.json({ error: 'unauthorized', message: 'Send Authorization: Bearer <token>' }, 401);
    }
    if (who.scope === 'import') return c.json({ error: 'forbidden' }, 403);
    const server = createMcpServer(svc, who, { assetsDir });
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
      maxRequestBodySize: MAX_BODY,
    });
    await server.connect(transport);
    return transport.handleRequest(c.req.raw);
  };
}
