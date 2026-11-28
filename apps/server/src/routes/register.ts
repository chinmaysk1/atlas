// Registers a route from the shared contract: method + path, auth/CSRF as the contract says, input
// parsed with the contract's zod schemas, errors mapped to `{ error, message?, fields? }`.
import { Hono } from 'hono';
import { ZodError } from 'zod';
import { AtlasError, routes, type RouteInput, type RouteName, type RouteResponse } from '@atlas/core';
import type { Ctx, Env, Mw } from '../types';

export interface Guards {
  requireAuth: Mw;
  csrfWrite: Mw;
}

export interface Reply<T> {
  body: T;
  status?: 200 | 201;
}
export const reply = <T>(body: T, status?: 200 | 201): Reply<T> => ({ body, status });

type Handler<K extends RouteName> = (c: Ctx, input: RouteInput<K>) => Promise<RouteResponse<K> | Reply<RouteResponse<K>>>;

const isReply = (v: unknown): v is Reply<unknown> => typeof v === 'object' && v !== null && 'body' in v && Object.keys(v).every((k) => k === 'body' || k === 'status');

export function register<K extends RouteName>(api: Hono<Env>, guards: Guards, name: K, handler: Handler<K>) {
  const def = routes[name] as (typeof routes)[RouteName] & { params?: import('zod').ZodTypeAny; query?: import('zod').ZodTypeAny; body?: import('zod').ZodTypeAny };
  const mws: Mw[] = [];
  if (def.auth) mws.push(guards.requireAuth);
  if (def.csrf) mws.push(guards.csrfWrite);
  api.on(def.method, [def.path], ...mws, async (c) => {
    const input = {
      params: def.params ? def.params.parse(c.req.param()) : undefined,
      query: def.query ? def.query.parse(Object.fromEntries(new URL(c.req.url).searchParams)) : undefined,
      body: undefined as unknown,
    };
    if (def.body) {
      let json: unknown;
      try {
        json = await c.req.json();
      } catch {
        throw new AtlasError('invalid_json', 400, 'The request body is not valid JSON');
      }
      input.body = def.body.parse(json);
    }
    const out = await handler(c, input as RouteInput<K>);
    if (isReply(out)) return c.json(out.body as object, out.status ?? 200);
    return c.json(out as object);
  });
}

export function errorHandler(err: Error, c: Ctx) {
  if (err instanceof ZodError) {
    return c.json({ error: 'invalid', message: err.issues[0]?.message ?? 'Invalid input', fields: err.flatten().fieldErrors }, 400);
  }
  if (err instanceof AtlasError) {
    return c.json({ error: err.code, message: err.message, ...(err.fields ? { fields: err.fields } : {}) }, err.status as 400);
  }
  console.error('[atlas] unhandled error', err);
  return c.json({ error: 'internal', message: 'Something went wrong' }, 500);
}
