import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Sql } from 'postgres';

const dir = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

/** Applies the numbered .sql files in order, once each, inside one transaction per file. */
export async function migrate(sql: Sql): Promise<void> {
  await sql`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`;
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (const name of files) {
    const done = await sql`SELECT 1 FROM schema_migrations WHERE name = ${name}`;
    if (done.length) continue;
    await sql.begin(async (tx) => {
      await tx.unsafe(readFileSync(join(dir, name), 'utf8'));
      await tx`INSERT INTO schema_migrations (name) VALUES (${name})`;
    });
  }
}
