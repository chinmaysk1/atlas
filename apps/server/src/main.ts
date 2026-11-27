import { serve } from '@hono/node-server';
import { migrate, users } from '@atlas/core';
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

const setupCode = new SetupCode(config.dataDir);
if ((await db.select({ id: users.id }).from(users).limit(1)).length === 0) await setupCode.ensure();

serve({ fetch: createApp({ db, config, setupCode }).fetch, port: config.port }, (info) =>
  console.log(`[atlas] listening on :${info.port}`),
);
