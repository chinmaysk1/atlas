// MCP token management and the copy-ready client setup snippets (session auth + CSRF, like the rest of /api).
import type { Hono } from 'hono';
import type { McpSetup, Services } from '@atlas/core';
import type { Config } from '../config';
import type { Env } from '../types';
import { reply, register, type Guards } from './register';

export function tokenRoutes(api: Hono<Env>, guards: Guards, svc: Services, config: Config) {
  register(api, guards, 'listTokens', async () => ({ tokens: await svc.tokens.list() }));
  register(api, guards, 'createToken', async (_c, { body }) => reply(await svc.tokens.create(body), 201));
  register(api, guards, 'deleteToken', async (_c, { params }) => ({ token: await svc.tokens.revoke(params.id) }));

  register(api, guards, 'mcpSetup', async (c) => {
    let origin = config.publicOrigin;
    if (!origin) {
      const host = c.req.header('host') ?? new URL(c.req.url).host;
      const proto =
        (config.trustProxy ? c.req.header('x-forwarded-proto') : null) ?? new URL(c.req.url).protocol.replace(':', '');
      origin = `${proto}://${host}`;
    }
    return setupSnippets(origin.replace(/\/+$/, ''));
  });
}

export function setupSnippets(origin: string): McpSetup {
  const url = `${origin}/mcp`;
  return {
    url,
    claudeCode: `claude mcp add --transport http atlas ${url} --header "Authorization: Bearer <token>"`,
    codex: {
      config: `[mcp_servers.atlas]\nurl = "${url}"\nbearer_token_env_var = "ATLAS_MCP_TOKEN"`,
      env: `setx ATLAS_MCP_TOKEN "<token>"   # Windows; on macOS/Linux: export ATLAS_MCP_TOKEN="<token>"`,
    },
  };
}
