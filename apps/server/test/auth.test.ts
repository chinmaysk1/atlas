import { mkdtempSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { migrate, type MeResponse } from '@atlas/core';
import { createApp } from '../src/app';
import type { Config } from '../src/config';
import { createDb } from '../src/db';
import { SetupCode } from '../src/setup-code';

const url = process.env.TEST_DATABASE_URL!;
const { sql, db } = createDb(url);
const dirs: string[] = [];

const ORIGIN = 'http://atlas.test';
const PASSWORD = 'correct horse battery';

type Extra = { ip?: string; cookie?: string; csrf?: string };

async function makeApp(overrides: Partial<Config> = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'atlas-data-'));
  dirs.push(dataDir);
  const setupCode = new SetupCode(dataDir);
  await setupCode.ensure();
  const config: Config = {
    databaseUrl: url,
    port: 0,
    dataDir,
    webDist: null,
    publicOrigin: null,
    cookieSecure: true,
    trustProxy: true,
    rateLimitPerMinute: 1000,
    ...overrides,
  };
  const app = createApp({ db, config, setupCode });
  const code = (await setupCode.read())!;

  const call = (path: string, init: RequestInit & Extra = {}) => {
    const headers: Record<string, string> = {
      host: 'atlas.test',
      origin: ORIGIN,
      'content-type': 'application/json',
      'x-forwarded-for': init.ip ?? '10.0.0.1',
    };
    if (init.cookie) headers.cookie = init.cookie;
    if (init.csrf) headers['x-csrf-token'] = init.csrf;
    return app.request(path, { ...init, headers: { ...headers, ...(init.headers as object) } });
  };
  const post = (path: string, body?: unknown, extra: Extra = {}) =>
    call(path, {
      method: 'POST',
      body: body === undefined ? undefined : JSON.stringify(body),
      ...extra,
    });
  return { app, call, post, code, dataDir, setupCode };
}

const meOf = async (res: Response) => (await res.json()) as MeResponse;
const cookieOf = (res: Response) => (res.headers.get('set-cookie') ?? '').split(';')[0]!;

beforeEach(async () => {
  await migrate(sql);
  await sql`TRUNCATE users, sessions, auth_throttle CASCADE`;
});
afterAll(async () => {
  await sql.end();
  dirs.forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const setupBody = (code: string) => ({ setupCode: code, username: 'chinmay', password: PASSWORD });

describe('health and me', () => {
  it('reports health and setup state', async () => {
    const { call } = await makeApp();
    expect((await call('/api/health')).status).toBe(200);
    const me = await meOf(await call('/api/me'));
    expect(me).toEqual({ setupRequired: true, user: null, csrfToken: null });
  });
});

describe('setup', () => {
  it('rejects a wrong setup code', async () => {
    const { post } = await makeApp();
    const res = await post('/api/setup', setupBody('WRONG-CODE-0000'));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'invalid_code' });
  });

  it('works once with the right code, then closes for good', async () => {
    const { post, call, code, setupCode } = await makeApp();
    const res = await post('/api/setup', setupBody(code));
    expect(res.status).toBe(201);
    const cookie = cookieOf(res);
    expect(cookie).toMatch(/^__Host-atlas=/);
    expect(await setupCode.read()).toBeNull();

    const me = await meOf(await call('/api/me', { cookie }));
    expect(me.user?.username).toBe('chinmay');
    expect(me.setupRequired).toBe(false);

    const again = await post('/api/setup', { ...setupBody(code), username: 'someoneelse' });
    expect(again.status).toBe(403);
    expect(await again.json()).toEqual({ error: 'setup_closed' });
    expect((await sql`SELECT count(*)::int AS n FROM users`)[0]!.n).toBe(1);
  });

  it('concurrent setups create only one user', async () => {
    const { post, code } = await makeApp();
    const rs = await Promise.all(
      ['a1b', 'c2d', 'e3f'].map((u) => post('/api/setup', { ...setupBody(code), username: u })),
    );
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    expect((await sql`SELECT count(*)::int AS n FROM users`)[0]!.n).toBe(1);
  });

  it('stores an argon2id hash; the code file exists until setup succeeds', async () => {
    const { post, code, dataDir } = await makeApp();
    expect(readFileSync(join(dataDir, 'setup-code.txt'), 'utf8').trim()).toBe(code);
    await post('/api/setup', setupBody(code));
    const [u] = await sql`SELECT password_hash FROM users`;
    expect(u!.password_hash).toMatch(/^\$argon2id\$/);
    expect(existsSync(join(dataDir, 'setup-code.txt'))).toBe(false);
  });

  it('validates username and password', async () => {
    const { post, code } = await makeApp();
    const res = await post('/api/setup', { setupCode: code, username: 'a', password: 'short' });
    expect(res.status).toBe(400);
  });

  it('locks setup after repeated wrong codes', async () => {
    const { post, code } = await makeApp();
    for (let i = 0; i < 5; i++) await post('/api/setup', setupBody('NOPE-NOPE-NOPE'));
    const res = await post('/api/setup', setupBody(code));
    expect(res.status).toBe(429);
  });
});

describe('login, sessions, logout', () => {
  async function withUser(overrides: Partial<Config> = {}) {
    const ctx = await makeApp(overrides);
    await ctx.post('/api/setup', setupBody(ctx.code));
    return ctx;
  }
  const creds = { username: 'chinmay', password: PASSWORD };

  it('logs in with the right password and sets a hardened cookie', async () => {
    const { post, call } = await withUser();
    const res = await post('/api/login', creds);
    expect(res.status).toBe(200);
    const raw = res.headers.get('set-cookie')!;
    expect(raw).toMatch(/HttpOnly/i);
    expect(raw).toMatch(/Secure/i);
    expect(raw).toMatch(/SameSite=Lax/i);
    expect(raw).toMatch(/Max-Age=31536000/);
    const me = await meOf(await call('/api/me', { cookie: cookieOf(res) }));
    expect(me.user?.username).toBe('chinmay');
    expect(me.csrfToken).toBeTruthy();
  });

  it('rejects a wrong password and an unknown user the same way', async () => {
    const { post } = await withUser();
    const a = await post('/api/login', { username: 'chinmay', password: 'wrong-password-1' });
    const b = await post('/api/login', { username: 'nobody', password: 'wrong-password-1' });
    expect(a.status).toBe(401);
    expect(await a.json()).toEqual(await b.json());
  });

  it('locks the account after 5 failures, even for the right password', async () => {
    const { post } = await withUser();
    for (let i = 0; i < 5; i++) {
      const r = await post(
        '/api/login',
        { username: 'chinmay', password: 'wrong-password-1' },
        { ip: `10.1.0.${i}` },
      );
      expect(r.status).toBe(401);
    }
    const locked = await post('/api/login', creds, { ip: '10.9.9.9' });
    expect(locked.status).toBe(429);
    expect(Number(locked.headers.get('retry-after'))).toBeGreaterThan(0);
    await sql`UPDATE auth_throttle SET locked_until = now() - interval '1 second'`;
    const ok = await post('/api/login', creds, { ip: '10.9.9.9' });
    expect(ok.status).toBe(200);
  });

  it('rate limits requests per IP', async () => {
    const ctx = await makeApp({ rateLimitPerMinute: 3 });
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) {
      codes.push((await ctx.post('/api/login', { username: 'x', password: 'y' })).status);
    }
    expect(codes.slice(3)).toEqual([429, 429]);
  });

  it('slides the session expiry when used after an hour', async () => {
    const { post, call } = await withUser();
    const cookie = cookieOf(await post('/api/login', creds));
    await sql`UPDATE sessions SET last_seen_at = now() - interval '2 hours', expires_at = now() + interval '10 days'`;
    const me = await call('/api/me', { cookie });
    expect(me.status).toBe(200);
    expect(me.headers.get('set-cookie')).toMatch(/Max-Age=31536000/);
    const rows = await sql`SELECT extract(epoch FROM expires_at - now()) AS secs FROM sessions ORDER BY expires_at DESC LIMIT 1`;
    expect(Number(rows[0]!.secs)).toBeGreaterThan(364 * 86400);
  });

  it('does not refresh a session used within the hour', async () => {
    const { post, call } = await withUser();
    const cookie = cookieOf(await post('/api/login', creds));
    const me = await call('/api/me', { cookie });
    expect(me.headers.get('set-cookie')).toBeNull();
  });

  it('treats an expired session as signed out', async () => {
    const { post, call } = await withUser();
    const cookie = cookieOf(await post('/api/login', creds));
    await sql`UPDATE sessions SET expires_at = now() - interval '1 minute'`;
    const me = await meOf(await call('/api/me', { cookie }));
    expect(me.user).toBeNull();
  });

  it('logout needs the CSRF token and ends the session', async () => {
    const { post, call } = await withUser();
    const cookie = cookieOf(await post('/api/login', creds));
    const me = await meOf(await call('/api/me', { cookie }));

    expect((await post('/api/logout', undefined, { cookie })).status).toBe(403);
    expect((await post('/api/logout', undefined, { cookie, csrf: 'bad' })).status).toBe(403);
    const out = await post('/api/logout', undefined, { cookie, csrf: me.csrfToken ?? undefined });
    expect(out.status).toBe(200);
    const after = await meOf(await call('/api/me', { cookie }));
    expect(after.user).toBeNull();
    expect((await sql`SELECT count(*)::int AS n FROM sessions`)[0]!.n).toBe(1); // only the session from setup remains
  });

  it('rejects cross-origin and origin-less POSTs', async () => {
    const { call } = await withUser();
    const body = JSON.stringify(creds);
    const evil = await call('/api/login', {
      method: 'POST',
      body,
      headers: { origin: 'https://evil.example' },
    });
    expect(evil.status).toBe(403);
    const none = await call('/api/login', { method: 'POST', body, headers: { origin: '' } });
    expect(none.status).toBe(403);
  });
});
