export interface Config {
  databaseUrl: string;
  port: number;
  dataDir: string;
  webDist: string | null;
  /** e.g. https://example.com. If unset the Host header is used for the Origin check. */
  publicOrigin: string | null;
  cookieSecure: boolean;
  trustProxy: boolean;
  /** Max login/setup requests per IP per minute (in-memory). */
  rateLimitPerMinute: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required');
  return {
    databaseUrl,
    port: Number(env.PORT ?? 3000),
    dataDir: env.DATA_DIR ?? '/data',
    webDist: env.WEB_DIST ?? null,
    publicOrigin: env.PUBLIC_ORIGIN ?? null,
    cookieSecure: (env.COOKIE_SECURE ?? 'true') !== 'false',
    trustProxy: (env.TRUST_PROXY ?? 'false') === 'true',
    rateLimitPerMinute: Number(env.RATE_LIMIT_PER_MINUTE ?? 20),
  };
}
