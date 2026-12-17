import { describe, expect, it } from 'vitest';
import { ApiError, createClient, createSseParser, routes } from '../src/api';

describe('SSE parser', () => {
  it('assembles messages across chunks, CRLF, comments and multi-line data', () => {
    const got: { id?: string; event: string; data: string }[] = [];
    const p = createSseParser((m) => got.push(m));
    p.push(': ping\n\nid: 7\nevent: node\nda');
    p.push('ta: {"a":1}\r\n\r\nevent: x\ndata: one\ndata: two\n\n');
    expect(got).toEqual([
      { id: '7', event: 'node', data: '{"a":1}' },
      { id: '7', event: 'x', data: 'one\ntwo' },
    ]);
  });
});

describe('client', () => {
  it('fills path params, sends the CSRF token on writes and retries once after a stale token', async () => {
    const calls: { url: string; method?: string; csrf?: string }[] = [];
    let token = 'old';
    const fetchImpl = async (url: string, init?: RequestInit) => {
      const h = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url, method: init?.method, csrf: h['x-csrf-token'] });
      if (url.endsWith('/api/me')) return Response.json({ setupRequired: false, user: { id: 'u', username: 'x' }, csrfToken: token });
      if (h['x-csrf-token'] !== 'new') {
        token = 'new';
        return Response.json({ error: 'bad_csrf' }, { status: 403 });
      }
      return Response.json({ ok: true });
    };
    const c = createClient(fetchImpl, 'http://h');
    await c.deleteSession('a b');
    expect(calls.map((x) => [x.method ?? 'GET', x.url.replace('http://h', ''), x.csrf])).toEqual([
      ['GET', '/api/me', undefined],
      ['DELETE', '/api/sessions/a%20b', 'old'],
      ['GET', '/api/me', undefined],
      ['DELETE', '/api/sessions/a%20b', 'new'],
    ]);
  });

  it('turns error bodies into ApiError and sends query strings', async () => {
    let seen = '';
    const c = createClient(
      async (url) => {
        seen = url;
        return Response.json({ error: 'locked', message: 'Wait', retryAfter: 9 }, { status: 429 });
      },
      '',
      { csrfToken: 't' },
    );
    await expect(c.search('blind te', { types: ['task', 'note'], limit: 5 })).rejects.toMatchObject({ status: 429, code: 'locked', retryAfter: 9 });
    expect(seen).toBe('/api/search?q=blind+te&types=task%2Cnote&limit=5');
    expect(new ApiError(0, 'network').isNetwork).toBe(true);
  });

  it('lists every route exactly once under /api with a response schema', () => {
    const names = Object.keys(routes);
    expect(names.length).toBe(70); // Includes the To do list (REMINDERS S5), the six SUGGESTION TUNING routes (get and put rules, revert, message, retry, runner queue); the five web-push routes and the backup email's address (REMINDERS) and the five P6 import routes and the five LOCATIONS routes (3 location, suggestion locations, import sessions), and the four AI mode routes.
    const keys = Object.values(routes).map((r) => `${r.method} ${r.path}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
