// UI6b: wipe ALL world data (cli wipe-world). Keeps users, sessions, auth_throttle, tokens and settings
// (theme, island style colours) and leaves settings.world_seeded = true, so a restart does not re-seed.
import { readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Sql } from 'postgres';

/**
 * Every world table (migrations 0002-0005, 0008). TRUNCATE without CASCADE: if a later migration adds a table
 * that references one of these and it is not listed here, Postgres refuses and nothing is deleted.
 */
export const WORLD_TABLES = [
  'nodes',
  'places',
  'landmarks',
  'links',
  'revisions',
  'sources',
  'attachments',
  'attachment_chunks',
  'suggestions',
  'suggestion_messages', // SUGGESTION TUNING (0009): the Propose thread under a rules proposal; it references suggestions
  'suggestion_drops', // SUGGESTION TUNING (0009): what the proposal filters refused
  'activity',
  'sync_ops',
  'assets',
  'asset_jobs',
  'search_misses',
  'import_excerpts',
  'reminder_sends', // REMINDERS (0008): the ledger of sent reminders; it references nodes
] as const;

/** Folders on the data volume that hold world files: custom asset glb/png and attachment bytes. */
export const WORLD_DIRS = ['assets', 'files'] as const;

export interface WipePlan {
  rows: Record<string, number>;
  files: Record<string, { count: number; bytes: number }>;
}

async function walk(dir: string): Promise<{ count: number; bytes: number }> {
  let count = 0;
  let bytes = 0;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return { count, bytes };
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      const r = await walk(p);
      count += r.count;
      bytes += r.bytes;
    } else {
      count++;
      bytes += (await stat(p).catch(() => ({ size: 0 }))).size;
    }
  }
  return { count, bytes };
}

export async function planWipe(sql: Sql, dataDir: string): Promise<WipePlan> {
  const rows: Record<string, number> = {};
  for (const t of WORLD_TABLES) {
    const [r] = await sql.unsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${t}`);
    rows[t] = Number(r?.n ?? 0);
  }
  const files: WipePlan['files'] = {};
  for (const d of WORLD_DIRS) files[d] = await walk(join(dataDir, d));
  return { rows, files };
}

/** Deletes every world row in one transaction, then the world files. Returns what was there. */
export async function wipeWorld(sql: Sql, dataDir: string): Promise<WipePlan> {
  const plan = await planWipe(sql, dataDir);
  await sql.begin(async (tx) => {
    await tx.unsafe(`TRUNCATE ${WORLD_TABLES.join(', ')} RESTART IDENTITY`);
    await tx`INSERT INTO settings (id, world_seeded) VALUES (1, true) ON CONFLICT (id) DO UPDATE SET world_seeded = true`;
  });
  // only after the rows are gone: a failed transaction leaves every file in place
  for (const d of WORLD_DIRS) {
    const dir = join(dataDir, d);
    let entries: string[] = [];
    try {
      entries = await readdir(dir);
    } catch {
      continue;
    }
    for (const name of entries) await rm(join(dir, name), { recursive: true, force: true });
  }
  return plan;
}
