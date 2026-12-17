// Runner settings, all from the environment (infra/.env on the VM; see docs/P5-NOTES.md).
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_TIER_MODELS, type TierModels } from './tiers';

// tune: the weekly suggestion-rules review (OFF until RUNNER_ENABLE_TUNE=true); tune-revise: answers a Propose message
// on a rules proposal (user-initiated: no daily cap; only runs when a message is waiting).
export const JOB_NAMES = ['assets', 'canvas', 'extract', 'links', 'describe', 'tune', 'tune-revise'] as const;
export type JobName = (typeof JOB_NAMES)[number];
export const CLI_NAMES = ['claude', 'codex'] as const;
export type CliName = (typeof CLI_NAMES)[number];
/** Jobs that never count against the daily cap (the user is waiting for them, like AI mode). */
export const CAP_EXEMPT: ReadonlySet<JobName> = new Set<JobName>(['tune-revise']);

/** The CLIs a job may use, in order (Claude only when nothing is set). */
export const orderOf = (cfg: { order: Partial<Record<JobName, CliName[]>> }, job: JobName): CliName[] => cfg.order[job] ?? ['claude'];

/** The agent-runner package folder. */
export const PKG_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export interface RunnerConfig {
  /** Atlas MCP endpoint on the compose network (never the public URL). */
  mcpUrl: string;
  mcpToken: string;
  /** Atlas REST base (the runner's queue check for Propose messages). Default: the MCP url with /mcp swapped for /api. */
  apiUrl: string;
  /** The token's name (its actor name), used to recognise our own asset claims. */
  tokenName: string;
  stateDir: string;
  workDir: string;
  /** Max CLI runs per day (the cap resets at `capResetHour` local time, TZ from the environment). */
  dailyCap: number;
  capResetHour: number;
  jobTimeoutMs: number;
  backoffBaseMs: number;
  backoffMaxMs: number;
  /** Command (argv prefix) per CLI. */
  bins: Record<CliName, string[]>;
  /** Which CLIs a job may use, in order of preference (the next one is used while the first backs off). */
  order: Partial<Record<JobName, CliName[]>>;
  /** Per-CLI model override (RUNNER_CLAUDE_MODEL wins over the tiers). */
  models: Partial<Record<CliName, string>>;
  /** Claude model alias per tier (see tiers.ts). */
  tierModels: TierModels;
  codexHome: string;
  codexSandbox: string;
  disabled: Set<JobName>;
  /** Jobs per assets run (each takes at most 2 CLI attempts). */
  assetsPerRun: number;
  schedule: { assetsEveryMin: number; extractEveryMin: number; canvasEveryHours: number; linksAt: string; describeEveryMin: number; /** weekly rules review, "thu 04:15" (runner time zone) */ tuneAt: string };
  /** describe: files per run, pages read per scanned PDF per run, and the media tools it shells out to. */
  describe: { perRun: number; maxPages: number; ffmpeg: string[]; ffprobe: string[]; pdftoppm: string[] };
  canvas: { baseUrl: string | null; cookiesFile: string | null; days: number; announcementDays: number };
  importsDir: string;
  /** Where packages/world lives (kit sources the asset agent reads). */
  worldDir: string;
  /**
   * AI mode (the search bar's "Ask Atlas"): an internal HTTP endpoint the server calls with a shared secret.
   * Its CLI order is its OWN (RUNNER_CLI_ASK, default claude then codex): only AI mode falls back to Codex;
   * the scheduled jobs keep their own orders. No daily cap, no job lock.
   */
  ask: {
    /** Off unless set (RUNNER_ASK_SECRET). */
    secret: string | null;
    port: number;
    host: string;
    order: CliName[];
    /** Claude model alias and effort for AI mode (the user's choice: Sonnet, medium). */
    model: string;
    effort: string;
    timeoutMs: number;
    /** Questions running at once (each is one CLI process). */
    max: number;
  };
}

const num = (v: string | undefined, d: number) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);
const argv = (v: string | undefined, d: string[]) => {
  if (!v) return d;
  const t = v.trim();
  return t.startsWith('[') ? (JSON.parse(t) as string[]) : t.split(/\s+/);
};
const clis = (v: string | undefined, d: CliName[]): CliName[] => {
  if (!v) return d;
  const list = v.split(',').map((s) => s.trim()).filter((s): s is CliName => (CLI_NAMES as readonly string[]).includes(s));
  return list.length ? list : d;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): RunnerConfig {
  const stateDir = env.RUNNER_STATE_DIR ?? '/state';
  const home = env.HOME ?? '/home/node';
  return {
    mcpUrl: env.ATLAS_MCP_URL ?? 'http://server:3000/mcp',
    mcpToken: env.ATLAS_MCP_TOKEN ?? '',
    apiUrl: (env.ATLAS_API_URL ?? (env.ATLAS_MCP_URL ?? 'http://server:3000/mcp').replace(/\/mcp\/?$/, '/api')).replace(/\/+$/, ''),
    tokenName: env.ATLAS_TOKEN_NAME ?? 'runner',
    stateDir,
    workDir: env.RUNNER_WORK_DIR ?? join(PKG_DIR, '.work'),
    dailyCap: num(env.RUNNER_DAILY_CAP, 12),
    capResetHour: num(env.RUNNER_CAP_RESET_HOUR, 0),
    jobTimeoutMs: num(env.RUNNER_JOB_TIMEOUT_MIN, 25) * 60_000,
    backoffBaseMs: num(env.RUNNER_BACKOFF_BASE_MIN, 30) * 60_000,
    backoffMaxMs: num(env.RUNNER_BACKOFF_MAX_HOURS, 8) * 3_600_000,
    bins: { claude: argv(env.RUNNER_CLAUDE_BIN, ['claude']), codex: argv(env.RUNNER_CODEX_BIN, ['codex']) },
    order: {
      assets: clis(env.RUNNER_CLI_ASSETS, ['claude']),
      canvas: clis(env.RUNNER_CLI_CANVAS, ['claude']),
      extract: clis(env.RUNNER_CLI_EXTRACT, ['claude']),
      links: clis(env.RUNNER_CLI_LINKS, ['claude']),
      describe: clis(env.RUNNER_CLI_DESCRIBE, ['claude']),
      // the tuner runs on Claude only (the user's subscription)
      tune: ['claude'],
      'tune-revise': ['claude'],
    },
    models: {
      ...(env.RUNNER_CLAUDE_MODEL ? { claude: env.RUNNER_CLAUDE_MODEL } : {}),
      ...(env.RUNNER_CODEX_MODEL ? { codex: env.RUNNER_CODEX_MODEL } : {}),
    },
    tierModels: {
      light: env.RUNNER_MODEL_LIGHT || DEFAULT_TIER_MODELS.light,
      medium: env.RUNNER_MODEL_MEDIUM || DEFAULT_TIER_MODELS.medium,
      high: env.RUNNER_MODEL_HIGH || DEFAULT_TIER_MODELS.high,
    },
    codexHome: env.CODEX_HOME ?? join(home, '.codex'),
    codexSandbox: env.RUNNER_CODEX_SANDBOX ?? 'workspace-write',
    // `describe` is OFF unless RUNNER_ENABLE_DESCRIBE=true (the overseer lifts it after a deploy), whatever RUNNER_DISABLE says.
    disabled: new Set([
      ...(env.RUNNER_DISABLE ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter((s): s is JobName => (JOB_NAMES as readonly string[]).includes(s)),
      ...(env.RUNNER_ENABLE_DESCRIBE === 'true' ? [] : (['describe'] as JobName[])),
      // the weekly rules review is OFF until RUNNER_ENABLE_TUNE=true (after the user approved the first rules)
      ...(env.RUNNER_ENABLE_TUNE === 'true' ? [] : (['tune'] as JobName[])),
    ]),
    assetsPerRun: num(env.RUNNER_ASSETS_PER_RUN, 2),
    schedule: {
      assetsEveryMin: num(env.RUNNER_ASSETS_EVERY_MIN, 30),
      extractEveryMin: num(env.RUNNER_EXTRACT_EVERY_MIN, 15),
      canvasEveryHours: num(env.RUNNER_CANVAS_EVERY_HOURS, 6),
      linksAt: env.RUNNER_LINKS_AT ?? '03:30',
      describeEveryMin: num(env.RUNNER_DESCRIBE_EVERY_MIN, 15),
      tuneAt: env.RUNNER_TUNE_AT ?? 'thu 04:15',
    },
    describe: {
      perRun: num(env.RUNNER_DESCRIBE_PER_RUN, 20),
      maxPages: num(env.RUNNER_DESCRIBE_MAX_PAGES, 20),
      ffmpeg: argv(env.RUNNER_FFMPEG, ['ffmpeg']),
      ffprobe: argv(env.RUNNER_FFPROBE, ['ffprobe']),
      pdftoppm: argv(env.RUNNER_PDFTOPPM, ['pdftoppm']),
    },
    canvas: {
      baseUrl: env.CANVAS_BASE_URL ? env.CANVAS_BASE_URL.replace(/\/+$/, '') : null,
      cookiesFile: env.CANVAS_COOKIES_FILE ?? (env.CANVAS_BASE_URL ? '/canvas/cookies.json' : null),
      days: num(env.CANVAS_DAYS_AHEAD, 14),
      announcementDays: num(env.CANVAS_ANNOUNCEMENT_DAYS, 7),
    },
    importsDir: env.RUNNER_IMPORTS_DIR ?? join(stateDir, 'imports'),
    worldDir: env.ATLAS_WORLD_DIR ?? resolve(PKG_DIR, '../../packages/world'),
    ask: {
      secret: env.RUNNER_ASK_SECRET || null,
      port: num(env.RUNNER_ASK_PORT, 3100),
      host: env.RUNNER_ASK_HOST || '0.0.0.0',
      order: clis(env.RUNNER_CLI_ASK, ['claude', 'codex']),
      model: env.RUNNER_ASK_MODEL || 'sonnet',
      effort: env.RUNNER_ASK_EFFORT || 'medium',
      timeoutMs: num(env.RUNNER_ASK_TIMEOUT_MIN, 10) * 60_000,
      max: num(env.RUNNER_ASK_MAX, 2),
    },
  };
}
