import { serve } from '@hono/node-server';
import { createServices, migrate, seedDatabase, users } from '@atlas/core';
import { createApp } from './app';
import { loadConfig } from './config';
import { createDb } from './db';
import { SetupCode } from './setup-code';

const config = loadConfig();
const { sql, db } = createDb(config.databaseUrl);

// Postgres may still be starting; retry for a while.
for (let i = 0; ; i++) {
  try {
    await migrate(sql);
    break;
  } catch (err) {
    if (i >= 30) throw err;
    console.log('[atlas] waiting for database...');
    await new Promise((r) => setTimeout(r, 2000));
  }
}

// Production seed: the areas, districts and landmarks only. ATLAS_SEED_FIXTURES=true (dev / e2e) adds
// the P1 fixture notes, tasks and links too. Does nothing once the database has any node.
const seeded = await seedDatabase(db, { fixtures: process.env.ATLAS_SEED_FIXTURES === 'true' });
if (seeded.seeded) console.log(`[atlas] seeded the world${seeded.fixtures ? ' with fixtures' : ''}`);

const setupCode = new SetupCode(config.dataDir);
if ((await db.select({ id: users.id }).from(users).limit(1)).length === 0) await setupCode.ensure();

const app = createApp({ db, config, setupCode, services: createServices(db, undefined, { dataDir: config.dataDir }) });
void app.extractor.kick(); // pick up files whose text was still pending when the server last stopped

const server = serve({ fetch: app.fetch, port: config.port }, (info) => console.log(`[atlas] listening on :${info.port}`));
// Node ends a request that takes longer than 5 minutes to arrive; a 200 MB video from a phone can. Allow 30.
if ('requestTimeout' in server) server.requestTimeout = 30 * 60_000;
