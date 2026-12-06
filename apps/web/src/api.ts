import type { MeResponse } from '@atlas/core/auth';

export type { MeResponse };

let csrf: string | null = null;

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    public retryAfter?: number,
    public fields?: Record<string, string[] | undefined>,
  ) {
    super(code);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(csrf && init?.method === 'POST' ? { 'X-CSRF-Token': csrf } : {}),
      ...init?.headers,
    },
  });
  const data = (await res.json().catch(() => ({}))) as {
    error?: string;
    retryAfter?: number;
    fields?: Record<string, string[] | undefined>;
  };
  if (!res.ok) throw new ApiError(res.status, data.error ?? 'error', data.retryAfter, data.fields);
  return data as T;
}

export async function getMe(): Promise<MeResponse> {
  const me = await request<MeResponse>('/api/me');
  csrf = me.csrfToken;
  return me;
}

export const setup = (body: { setupCode: string; username: string; password: string }) =>
  request('/api/setup', { method: 'POST', body: JSON.stringify(body) });

export const login = (body: { username: string; password: string }) =>
  request('/api/login', { method: 'POST', body: JSON.stringify(body) });

export const logout = () => request('/api/logout', { method: 'POST' });

/** TEMP: tap debugging (see tapdebug.ts). */
export const postTaps = (taps: unknown[]) => request('/api/debug/taps', { method: 'POST', body: JSON.stringify(taps) });
