import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';

// Uses TEST_DATABASE_URL if given (for example a throwaway Postgres container), else a real
// Postgres started from the embedded-postgres binaries in a temp dir.
export default async function setup() {
  if (process.env.TEST_DATABASE_URL) return;
  const dir = mkdtempSync(join(tmpdir(), 'atlas-runner-pg-'));
  const port = 54331; // not the server tests' 54329 or the e2e stack's 54330 (pnpm -r test runs packages in parallel)
  const pg = new EmbeddedPostgres({
    databaseDir: dir,
    user: 'atlas',
    password: 'atlas',
    port,
    initdbFlags: ['--locale=C', '--encoding=UTF8'],
    persistent: false,
    onLog: () => {},
    onError: () => {},
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('atlas_runner_test');
  process.env.TEST_DATABASE_URL = `postgres://atlas:atlas@localhost:${port}/atlas_runner_test`;
  return async () => {
    await pg.stop();
    rmSync(dir, { recursive: true, force: true });
  };
}
