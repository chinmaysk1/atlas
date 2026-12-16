// Starts a throwaway Postgres + the built app on :4173 for Playwright. Not used in production.
// Env overrides (to run two stacks side by side): ATLAS_E2E_PORT, ATLAS_E2E_PG_PORT, ATLAS_E2E_DATA.
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import EmbeddedPostgres from 'embedded-postgres';

const dbDir = mkdtempSync(join(tmpdir(), 'atlas-e2e-pg-'));
const port = process.env.ATLAS_E2E_PORT ?? '4173';
const pgPort = Number(process.env.ATLAS_E2E_PG_PORT ?? 54330);
const dataDir = process.env.ATLAS_E2E_DATA ?? join(tmpdir(), 'atlas-e2e-data');
rmSync(dataDir, { recursive: true, force: true });
mkdirSync(dataDir, { recursive: true });

const pg = new EmbeddedPostgres({
  databaseDir: dbDir,
  user: 'atlas',
  password: 'atlas',
  port: pgPort,
  initdbFlags: ['--locale=C', '--encoding=UTF8'],
  persistent: false,
  onLog: () => {},
  onError: () => {},
});
await pg.initialise();
await pg.start();
await pg.createDatabase('atlas_e2e');

// AI mode: the runner's ask endpoint with the fake CLI standing in for Claude Code / Codex (e2e/fixtures/ask-script.json)
const askPort = process.env.ATLAS_E2E_ASK_PORT ?? String(Number(port) + 10);
const askSecret = 'e2e-ask-secret';
const fakeCli = JSON.stringify([process.execPath, resolve('apps/agent-runner/test/fake-cli.mjs')]);
const runner = spawn('pnpm', ['--filter', '@atlas/agent-runner', 'runner', 'ask-server'], {
  shell: true,
  stdio: 'inherit',
  env: {
    ...process.env,
    ATLAS_MCP_URL: `http://localhost:${port}/mcp`,
    RUNNER_ASK_SECRET: askSecret,
    RUNNER_ASK_PORT: askPort,
    RUNNER_ASK_HOST: '127.0.0.1',
    RUNNER_CLAUDE_BIN: fakeCli,
    RUNNER_CODEX_BIN: fakeCli,
    RUNNER_STATE_DIR: join(dataDir, 'runner-state'),
    RUNNER_WORK_DIR: join(dataDir, 'runner-work'),
    CODEX_HOME: join(dataDir, 'runner-codex'),
    FAKE_CLI_SCRIPT: resolve('e2e/fixtures/ask-script.json'),
    FAKE_CLI_LOG: join(dataDir, 'fake-cli.jsonl'),
  },
});

const server = spawn('pnpm', ['--filter', '@atlas/server', 'start'], {
  shell: true,
  stdio: 'inherit',
  env: {
    ...process.env,
    DATABASE_URL: `postgres://atlas:atlas@localhost:${pgPort}/atlas_e2e`,
    PORT: port,
    DATA_DIR: dataDir,
    WEB_DIST: resolve('apps/web/dist'),
    COOKIE_SECURE: 'false',
    // dev/e2e only: the P1 fixture notes, tasks and links (production seeds areas + landmarks only)
    ATLAS_SEED_FIXTURES: 'true',
    // notifications: pushes go to a file in the data dir instead of Apple/Google/Mozilla (never the network)
    ATLAS_PUSH_DRIVER: 'fake',
    RUNNER_ASK_URL: `http://127.0.0.1:${askPort}`,
    RUNNER_ASK_SECRET: askSecret,
  },
});

const stop = async () => {
  server.kill();
  runner.kill();
  await pg.stop().catch(() => {});
  rmSync(dbDir, { recursive: true, force: true });
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
