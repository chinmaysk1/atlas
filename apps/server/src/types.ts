import type { Context, MiddlewareHandler } from 'hono';

export interface SessionInfo {
  id: string;
  csrfToken: string;
  user: { id: string; username: string };
}
export type Env = { Variables: { session: SessionInfo | null } };
export type Ctx = Context<Env>;
export type Mw = MiddlewareHandler<Env>;
