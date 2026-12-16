import { smtpFromEnv, type SmtpConfig } from './reminders/email';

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
  /** AI mode: the agent runner's internal ask endpoint (e.g. http://agent-runner:3100). Unset: AI mode is off. */
  askRunnerUrl?: string | null;
  /** AI mode: shared secret for that endpoint (the runner has the same RUNNER_ASK_SECRET). */
  askSecret?: string | null;
  /** AI mode: a thread with no activity for this many minutes is forgotten (default 120). */
  askIdleMinutes?: number;
  /** Web push `sub` claim (VAPID_SUBJECT): a mailto: or https URL. Defaults to the public origin. */
  vapidSubject?: string | null;
  /** 'fake' (ATLAS_PUSH_DRIVER=fake) accepts every push without the network: tests and e2e only. */
  pushDriver?: 'web' | 'fake';
  /** Backup email (ALERT_SMTP_HOST / _PORT / _USER / _PASSWORD, ALERT_FROM, ALERT_TO). Null: email is not set up. */
  smtp?: SmtpConfig | null;
  /** REMINDERS_DISABLE=true: the server does not send reminders (the scheduler never starts). */
  remindersDisabled?: boolean;
  /** Seconds between reminder checks (REMINDER_TICK_SECONDS, default 20). */
  reminderTickMs?: number;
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
    askRunnerUrl: env.RUNNER_ASK_URL || null,
    askSecret: env.RUNNER_ASK_SECRET || null,
    askIdleMinutes: Number(env.ASK_IDLE_MINUTES || 120),
    vapidSubject: env.VAPID_SUBJECT || null,
    pushDriver: env.ATLAS_PUSH_DRIVER === 'fake' ? 'fake' : 'web',
    smtp: smtpFromEnv(env),
    remindersDisabled: env.REMINDERS_DISABLE === 'true',
    reminderTickMs: Number(env.REMINDER_TICK_SECONDS || 20) * 1000,
  };
}
