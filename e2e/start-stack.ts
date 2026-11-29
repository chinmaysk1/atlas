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
  },
});

const stop = async () => {
  server.kill();
  await pg.stop().catch(() => {});
  rmSync(dbDir, { recursive: true, force: true });
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
