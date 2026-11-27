// Starts a throwaway Postgres + the built app on :4173 for Playwright. Not used in production.
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import EmbeddedPostgres from 'embedded-postgres';

const dbDir = mkdtempSync(join(tmpdir(), 'atlas-e2e-pg-'));
const dataDir = join(tmpdir(), 'atlas-e2e-data');
rmSync(dataDir, { recursive: true, force: true });
mkdirSync(dataDir, { recursive: true });

const pg = new EmbeddedPostgres({
  databaseDir: dbDir,
  user: 'atlas',
  password: 'atlas',
  port: 54330,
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
    DATABASE_URL: 'postgres://atlas:atlas@localhost:54330/atlas_e2e',
    PORT: '4173',
    DATA_DIR: dataDir,
    WEB_DIST: resolve('apps/web/dist'),
    COOKIE_SECURE: 'false',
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
