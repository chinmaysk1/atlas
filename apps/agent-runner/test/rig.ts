// The in-process Atlas server (real Postgres, real MCP endpoint on a local port, so the fake CLI, a separate
// process, can reach it) plus a runner config whose CLIs are the fake CLI.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve, type ServerType } from '@hono/node-server';
import { createEventBus, createServices, migrate, seedDatabase, type Services } from '@atlas/core';
import { createApp } from '../../server/src/app';
import type { Config } from '../../server/src/config';
import { createDb } from '../../server/src/db';
import { SetupCode } from '../../server/src/setup-code';
import { loadConfig, type RunnerConfig } from '../src/config';
import { StatusStore } from '../src/status';

import { FAKE_CLI } from './fake';

export { FAKE_CLI };

const url = process.env.TEST_DATABASE_URL!;
export const { sql, db } = createDb(url);

export interface Rig {
  svc: Services;
  dataDir: string;
  stateDir: string;
  cfg: RunnerConfig;
  status: StatusStore;
  logFile: string;
  /** Writes the fake CLI's script for the next runs. */
  script(s: unknown): void;
  /** Lines the fake CLI logged (one per invocation). */
  invocations(): { flavour: string; argv: string[]; cwd: string; prompt: string }[];
  close(): Promise<void>;
}

export async function makeRig(overrides: Partial<RunnerConfig> = {}): Promise<Rig> {
  await migrate(sql);
  await sql`TRUNCATE users, sessions, auth_throttle, tokens CASCADE`;
  await sql`TRUNCATE nodes, links, places, landmarks, suggestions, suggestion_rules, suggestion_drops, revisions, activity, sources, sync_ops, assets, asset_jobs, import_excerpts RESTART IDENTITY CASCADE`;
  await seedDatabase(db, { fixtures: true, again: true });
  const root = mkdtempSync(join(tmpdir(), 'atlas-runner-'));
  const dataDir = join(root, 'data');
  const stateDir = join(root, 'state');
  const config: Config = {
    databaseUrl: url,
    port: 0,
    dataDir,
    webDist: null,
    publicOrigin: null,
    cookieSecure: false,
    trustProxy: false,
    rateLimitPerMinute: 1000,
  };
  const svc = createServices(db, createEventBus());
  const app = createApp({ db, config, setupCode: new SetupCode(dataDir), services: svc });
  const server: ServerType = await new Promise((ok) => {
    const s = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => ok(s));
  });
  const port = (server.address() as { port: number }).port;
  const token = await svc.tokens.create({ name: 'runner', scope: 'propose' });

  const scriptFile = join(root, 'script.json');
  const logFile = join(root, 'cli.jsonl');
  process.env.FAKE_CLI_SCRIPT = scriptFile;
  process.env.FAKE_CLI_LOG = logFile;
  writeFileSync(scriptFile, JSON.stringify({ steps: [] }));
  const cfg: RunnerConfig = {
    ...loadConfig({ HOME: root }),
    mcpUrl: `http://127.0.0.1:${port}/mcp`,
    mcpToken: token.secret,
    tokenName: 'runner',
    stateDir,
    workDir: join(root, 'work'),
    importsDir: join(stateDir, 'imports'),
    codexHome: join(root, 'codex-home'),
    bins: { claude: FAKE_CLI, codex: FAKE_CLI },
    jobTimeoutMs: 60_000,
    ...overrides,
  };
  return {
    svc,
    dataDir,
    stateDir,
    cfg,
    status: new StatusStore(stateDir, cfg.dailyCap),
    logFile,
    script: (s) => writeFileSync(scriptFile, JSON.stringify(s)),
    invocations: () => {
      try {
        return readFileSync(logFile, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l));
      } catch {
        return [];
      }
    },
    close: async () => {
      (server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
      await new Promise<void>((ok) => server.close(() => ok()));
      rmSync(root, { recursive: true, force: true });
    },
  };
}
