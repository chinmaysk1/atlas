import { and, eq, gt, sql as dsql } from 'drizzle-orm';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { secureHeaders } from 'hono/secure-headers';
import { createServices, loginInput, sessions, setupInput, users, type MeResponse, type Services } from '@atlas/core';
import type { Config } from './config';
import { hashPassword, randomToken, safeEqual, sha256, verifyPassword } from './crypto';
import type { Db } from './db';
import { SetupCode } from './setup-code';
import { clearFailures, lockedFor, LIMITS, RateLimiter, recordFailure } from './throttle';
import { staticHandler } from './static';
import { accountRoutes } from './routes/account';
import { brainRoutes } from './routes/brain';
import { eventRoutes } from './routes/events';
import { fileRoutes } from './routes/files';
import { agentFileRoute } from './routes/agent-files';
import { createExtractor } from './files/extract';
import { tokenRoutes } from './routes/tokens';
import { importRoutes } from './routes/imports';
import { mcpHandler } from './mcp/http';
import { AskHub } from './ask/hub';
import { askRoutes } from './routes/ask';
import { pushRoutes } from './routes/push';
import { rulesRoutes } from './routes/rules';
import { pushToAll } from './notify';
import { createSmtpEmailSender } from './reminders/email';
import { createFakePushSender, createWebPushSender, loadVapid, vapidSubject } from './reminders/push';
import { createReminderScheduler } from './reminders/scheduler';
import type { EmailSender, PushSender } from './reminders/types';
import { errorHandler, type Guards } from './routes/register';
import type { Env } from './types';

const YEAR_S = 365 * 24 * 3600;
const REFRESH_AFTER_MS = 60 * 60 * 1000; // sliding: re-extend at most once an hour
const SETUP_LOCK_ID = 7_266_001;

export interface AppDeps {
  db: Db;
  config: Config;
  setupCode: SetupCode;
  /** The shared services (and their event bus). Defaults to a fresh set over `db`. */
  services?: Services;
  /** Web push sender (tests pass a fake; otherwise built from the config and the VAPID file). */
  push?: PushSender;
  /** Backup email sender (null: off; undefined: built from the config). */
  email?: EmailSender | null;
  /** The clock the reminder scheduler uses (tests). */
  now?: () => Date;
  /** Wakes the agent runner for a job (tests pass a fake; otherwise POST /kick on the runner's internal endpoint, best effort). */
  kick?: (job: string) => void;
}

export function createApp({ db, config, setupCode, services, push: pushDep, email: emailDep, now, kick: kickDep }: AppDeps) {
  const svc = services ?? createServices(db, undefined, { dataDir: config.dataDir });
  svc.ctx.dataDir ??= config.dataDir;
  const extractor = createExtractor(svc, config.dataDir, (msg, err) => console.error(`[atlas] ${msg}`, err ?? ''));
  const ask = new AskHub({
    runnerUrl: config.askRunnerUrl ?? null,
    secret: config.askSecret ?? null,
    idleMs: (config.askIdleMinutes ?? 120) * 60_000,
  });
  const push =
    pushDep ??
    (config.pushDriver === 'fake'
      ? createFakePushSender(config.dataDir)
      : createWebPushSender({ keys: () => loadVapid(config.dataDir), subject: vapidSubject(config) }));
  // SUGGESTION TUNING: the rules proposal pushes ("3 changes to review", "Rules proposal revised")
  svc.ctx.notify ??= (n) => void pushToAll(db, push, n).catch((err) => console.error('[atlas] push failed', err));
  // SUGGESTION TUNING, Propose: wake the runner so a revision starts now (if this fails, the runner's minute tick finds it)
  const kick =
    kickDep ??
    ((job: string) => {
      if (!config.askRunnerUrl || !config.askSecret) return;
      void fetch(`${config.askRunnerUrl.replace(/\/+$/, '')}/kick`, {
        method: 'POST',
        headers: { authorization: `Bearer ${config.askSecret}`, 'content-type': 'application/json' },
        body: JSON.stringify({ job }),
        signal: AbortSignal.timeout(3000),
      }).catch(() => undefined);
    });
  const email = emailDep !== undefined ? emailDep : config.smtp ? createSmtpEmailSender(config.smtp) : null;
  const reminders = createReminderScheduler({
    db,
    svc,
    push,
    email,
    origin: config.publicOrigin,
    ...(now ? { now } : {}),
    ...(config.reminderTickMs ? { intervalMs: config.reminderTickMs } : {}),
    log: (msg, err) => console.error(`[atlas] ${msg}`, err ?? ''),
  });
  const app = new Hono<Env>();
  const cookieName = config.cookieSecure ? '__Host-atlas' : 'atlas';
  const limiter = new RateLimiter(config.rateLimitPerMinute);

  const clientIp = (c: Context): string => {
    if (config.trustProxy) {
      const xff = c.req.header('x-forwarded-for');
      const last = xff?.split(',').pop()?.trim();
      if (last) return last;
    }
    const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
    return env?.incoming?.socket?.remoteAddress ?? 'unknown';
  };

  const hasUser = async () => (await db.select({ id: users.id }).from(users).limit(1)).length > 0;

  const setSessionCookie = (c: Context, token: string) =>
    setCookie(c, cookieName, token, {
      httpOnly: true,
      secure: config.cookieSecure,
      sameSite: 'Lax',
      path: '/',
      maxAge: YEAR_S,
    });

  const issueSession = async (c: Context, userId: string) => {
    const token = randomToken();
    await db.insert(sessions).values({
      id: sha256(token),
      userId,
      csrfToken: randomToken(24),
      userAgent: c.req.header('user-agent')?.slice(0, 300) ?? null,
      expiresAt: new Date(Date.now() + YEAR_S * 1000),
    });
    setSessionCookie(c, token);
  };

  const pageHeaders = secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        // The 3D map needs WebAssembly (Meshopt decoder for the glb models) and blob: URLs (three.js
        // loads embedded textures and decoder workers through them). Without these the map is blank.
        scriptSrc: ["'self'", "'wasm-unsafe-eval'"],
        workerSrc: ["'self'", 'blob:'],
        imgSrc: ["'self'", 'data:', 'blob:'],
        // UI6: attachments show inline: video/audio from our origin, PDFs in a same-origin frame
        mediaSrc: ["'self'", 'blob:'],
        frameSrc: ["'self'", 'blob:'],
        objectSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        connectSrc: ["'self'", 'blob:', 'data:'],
        frameAncestors: ["'none'"],
      },
      referrerPolicy: 'same-origin',
      xFrameOptions: 'DENY',
  });
  // Attachment bytes set their own headers (X-Frame-Options SAMEORIGIN so a PDF can sit in the app's frame).
  const isFileRoute = (path: string) => /^\/(api\/attachments\/[^/]+\/file|agent-files\/)/.test(path);
  app.use('*', (c, next) => (isFileRoute(c.req.path) ? next() : pageHeaders(c, next)));

  // Load the session (and slide its expiry) for every API request.
  const loadSession: MiddlewareHandler<Env> = async (c, next) => {
    c.set('session', null);
    const token = getCookie(c, cookieName);
    if (token) {
      const id = sha256(token);
      const rows = await db
        .select({
          id: sessions.id,
          csrf: sessions.csrfToken,
          lastSeen: sessions.lastSeenAt,
          userId: users.id,
          username: users.username,
        })
        .from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId))
        .where(and(eq(sessions.id, id), gt(sessions.expiresAt, dsql`now()`)))
        .limit(1);
      const row = rows[0];
      if (row) {
        c.set('session', {
          id: row.id,
          csrfToken: row.csrf,
          user: { id: row.userId, username: row.username },
        });
        if (Date.now() - row.lastSeen.getTime() > REFRESH_AFTER_MS) {
          await db
            .update(sessions)
            .set({ lastSeenAt: new Date(), expiresAt: new Date(Date.now() + YEAR_S * 1000) })
            .where(eq(sessions.id, id));
          setSessionCookie(c, token); // restart the browser-side 1-year clock too
        }
      } else {
        deleteCookie(c, cookieName, { path: '/', secure: config.cookieSecure });
      }
    }
    await next();
  };

  // CSRF: mutating requests must come from our own origin; authenticated ones also carry the token.
  const csrf =
    (opts: { token: boolean }): MiddlewareHandler<Env> =>
    async (c, next) => {
      const origin = c.req.header('origin');
      const allowedHost = config.publicOrigin
        ? new URL(config.publicOrigin).host
        : c.req.header('host');
      let originHost: string | null = null;
      try {
        originHost = origin ? new URL(origin).host : null;
      } catch {
        /* invalid origin */
      }
      if (!originHost || originHost !== allowedHost) return c.json({ error: 'bad_origin' }, 403);
      if (opts.token) {
        const s = c.get('session');
        const sent = c.req.header('x-csrf-token');
        if (!s || !sent || !safeEqual(sent, s.csrfToken)) return c.json({ error: 'bad_csrf' }, 403);
      }
      await next();
    };

  const api = new Hono<Env>();
  api.use('*', async (c, next) => {
    await next();
    if (!c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'no-store');
  });
  api.use('*', loadSession);

  api.get('/health', async (c) => {
    try {
      await db.execute(dsql`select 1`);
      return c.json({ ok: true, storage: await svc.attachments.storage(), reminders: config.remindersDisabled ? { disabled: true } : reminders.status() });
    } catch {
      return c.json({ ok: false }, 503);
    }
  });

  api.get('/me', async (c) => {
    const s = c.get('session');
    const body: MeResponse = {
      setupRequired: s ? false : !(await hasUser()),
      user: s?.user ?? null,
      csrfToken: s?.csrfToken ?? null,
    };
    return c.json(body);
  });

  api.post('/setup', csrf({ token: false }), async (c) => {
    const ip = clientIp(c);
    if (!limiter.allow(`setup:${ip}`)) return c.json({ error: 'rate_limited' }, 429);
    if (await hasUser()) return c.json({ error: 'setup_closed' }, 403);
    const wait = await lockedFor(db, [`setup:${ip}`]);
    if (wait) return tooMany(c, wait);

    const parsed = setupInput.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: 'invalid', fields: parsed.error.flatten().fieldErrors }, 400);
    }
    const { setupCode: given, username, password } = parsed.data;
    const expected = await setupCode.read();
    if (!expected || !safeEqual(given.toUpperCase(), expected.toUpperCase())) {
      await recordFailure(db, `setup:${ip}`, LIMITS.setup);
      return c.json({ error: 'invalid_code' }, 403);
    }

    const passwordHash = await hashPassword(password);
    const userId = await db.transaction(async (tx) => {
      await tx.execute(dsql`SELECT pg_advisory_xact_lock(${SETUP_LOCK_ID})`);
      const existing = await tx.select({ id: users.id }).from(users).limit(1);
      if (existing.length) return null;
      const [u] = await tx
        .insert(users)
        .values({ username, passwordHash })
        .returning({ id: users.id });
      return u?.id ?? null;
    });
    if (!userId) return c.json({ error: 'setup_closed' }, 403);
    await setupCode.clear();
    await clearFailures(db, `setup:${ip}`);
    await issueSession(c, userId);
    return c.json({ ok: true }, 201);
  });

  api.post('/login', csrf({ token: false }), async (c) => {
    const ip = clientIp(c);
    if (!limiter.allow(`login:${ip}`)) return c.json({ error: 'rate_limited' }, 429);
    const parsed = loginInput.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid' }, 400);
    const { username, password } = parsed.data;
    const userKey = `user:${username.toLowerCase()}`;
    const ipKey = `ip:${ip}`;

    const wait = await lockedFor(db, [userKey, ipKey]);
    if (wait) return tooMany(c, wait);

    const [user] = await db
      .select()
      .from(users)
      .where(eq(dsql`lower(${users.username})`, username.toLowerCase()))
      .limit(1);
    const ok = await verifyPassword(user?.passwordHash ?? null, password);
    if (!ok || !user) {
      await recordFailure(db, userKey, LIMITS.user);
      await recordFailure(db, ipKey, LIMITS.ip);
      return c.json({ error: 'invalid_credentials' }, 401);
    }
    await clearFailures(db, userKey);
    await issueSession(c, user.id);
    return c.json({ ok: true });
  });

  api.post('/logout', csrf({ token: true }), async (c) => {
    const s = c.get('session');
    if (s) await db.delete(sessions).where(eq(sessions.id, s.id));
    deleteCookie(c, cookieName, { path: '/', secure: config.cookieSecure });
    return c.json({ ok: true });
  });

  // everything below needs a signed-in session; writes also need the CSRF token
  const guards: Guards = {
    requireAuth: async (c, next) => {
      if (!c.get('session')) return c.json({ error: 'unauthorized' }, 401);
      await next();
    },
    csrfWrite: csrf({ token: true }),
  };
  brainRoutes(api, guards, svc, config.dataDir);
  fileRoutes(api, guards, svc, config.dataDir, extractor);
  eventRoutes(api, guards, svc.bus);
  accountRoutes(api, guards, db, config, cookieName);
  tokenRoutes(api, guards, svc, config);
  importRoutes(api, guards, svc, db, clientIp);
  askRoutes(api, guards, ask);
  pushRoutes(api, guards, db, push, email);
  rulesRoutes(api, guards, svc, db, clientIp, kick);
  // TEMP (tap debugging on the user's iPhone): the app posts what each tap did; it only goes to the server log
  api.post('/debug/taps', guards.requireAuth, guards.csrfWrite, async (c) => {
    const body = await c.req.text();
    console.log(`[taps] ${body.slice(0, 20_000)}`);
    return c.json({ ok: true });
  });

  api.onError(errorHandler);
  api.notFound((c) => c.json({ error: 'not_found' }, 404));
  app.route('/api', api);

  // The MCP endpoint: Bearer tokens only (never the session cookie), no CSRF, no CSP needed (not a page).
  // AI mode's run tokens (memory only) are checked before the stored ones.
  app.all('/mcp', mcpHandler({ db, svc, config, clientIp, extraAuth: (raw) => ask.authenticate(raw) }));
  // The describe job's file download: Bearer token, the same one it uses for MCP.
  app.get('/agent-files/:id', agentFileRoute({ db, svc, config, clientIp }));

  if (config.webDist) app.get('*', staticHandler(config.webDist));
  return Object.assign(app, { extractor, ask, push, reminders });
}

function tooMany(c: Context, seconds: number) {
  c.header('Retry-After', String(seconds));
  return c.json({ error: 'locked', retryAfter: seconds }, 429);
}
