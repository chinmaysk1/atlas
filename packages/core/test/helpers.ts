import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from '../src/db/schema';
import { migrate } from '../src/db/migrate';
import { seedDatabase, seedId } from '../src/seed';
import { createEventBus, createServices, type Db, type Services } from '../src/services';
import type { SseEvent } from '../src/api/contract';

const url = process.env.TEST_DATABASE_URL!;
export const sql = postgres(url, { max: 5, onnotice: () => {} });
export const db: Db = drizzle(sql, { schema });

export const id = seedId;

let migrated = false;

export interface Harness {
  svc: Services;
  events: SseEvent[];
}

/** Fresh seeded database (areas + landmarks, optionally the dev fixtures) and a recording event bus. */
export async function fresh(opts: { fixtures?: boolean; seed?: boolean } = {}): Promise<Harness> {
  if (!migrated) {
    await migrate(sql);
    migrated = true;
  }
  await sql`TRUNCATE nodes, links, places, landmarks, suggestions, suggestion_rules, suggestion_drops, revisions, activity, sources, sync_ops, assets, asset_jobs RESTART IDENTITY CASCADE`;
  await sql`UPDATE settings SET palette = 'day', primary_color = '#0a84ff', secondary_color = '#34c759', place_view = 'cards'`;
  if (opts.seed !== false) await seedDatabase(db, { fixtures: opts.fixtures ?? true, again: true });
  const bus = createEventBus();
  const events: SseEvent[] = [];
  bus.subscribe((e) => events.push(e));
  return { svc: createServices(db, bus), events };
}

export async function count(table: string): Promise<number> {
  const r = await sql.unsafe(`SELECT count(*)::int AS n FROM ${table}`);
  return Number(r[0]!.n);
}
