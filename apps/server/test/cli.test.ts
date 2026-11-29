// The token-minting CLI (run inside the server container).
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createServices, migrate, seedDatabase, seedId } from '@atlas/core';
import { runCli } from '../src/cli';
import { createDb } from '../src/db';
import { WORLD_TABLES } from '../src/wipe';

const url = process.env.TEST_DATABASE_URL!;
const { sql, db } = createDb(url);
afterAll(() => sql.end());

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (s: string) => out.push(s), err: (s: string) => err.push(s) } };
}

describe('server cli', () => {
  it('creates, lists and revokes tokens; the secret is the only stdout line', async () => {
    await migrate(sql);
    await sql`TRUNCATE tokens CASCADE`;
    const a = io();
    expect(await runCli(['create-token', '--name', 'runner', '--scope', 'propose'], url, a.io)).toBe(0);
    expect(a.out).toHaveLength(1);
    expect(a.out[0]).toMatch(/^atl_/);
    const who = await createServices(db).tokens.authenticate(a.out[0]!);
    expect(who).toMatchObject({ name: 'runner', scope: 'propose' });

    const dup = io();
    expect(await runCli(['create-token', '--name', 'runner'], url, dup.io)).toBe(1);
    expect(dup.err.join()).toMatch(/already exists/);

    const bad = io();
    expect(await runCli(['create-token', '--name', 'x', '--scope', 'admin'], url, bad.io)).toBe(2);

    const importer = io();
    expect(await runCli(['create-token', '--name', 'pc', '--scope', 'import'], url, importer.io)).toBe(0);
    expect(importer.out).toHaveLength(1);
    expect(await createServices(db).tokens.authenticate(importer.out[0]!)).toMatchObject({ name: 'pc', scope: 'import' });

    const l = io();
    expect(await runCli(['list-tokens'], url, l.io)).toBe(0);
    expect(l.out.join('\n')).toMatch(/runner\s+propose\s+live/);

    const r = io();
    expect(await runCli(['revoke-token', 'runner'], url, r.io)).toBe(0);
    expect(await createServices(db).tokens.authenticate(a.out[0]!)).toBeNull();
  });

  it('migration 0006 marks an existing world as seeded', async () => {
    await migrate(sql);
    await sql`TRUNCATE nodes, links, places, landmarks, suggestions, revisions, activity, sources, sync_ops, assets, asset_jobs, import_excerpts RESTART IDENTITY CASCADE`;
    await seedDatabase(db, { fixtures: false, again: true });
    await sql`ALTER TABLE settings DROP COLUMN world_seeded`;
    await sql`DELETE FROM schema_migrations WHERE name = '0006_world_seeded.sql'`;
    await migrate(sql);
    expect((await sql`SELECT world_seeded FROM settings WHERE id = 1`)[0]!.world_seeded).toBe(true);
  });

  it('seeds a fresh database once, and wipe-world empties the world but keeps users, tokens and settings', async () => {
    await migrate(sql);
    await sql`TRUNCATE users, sessions, auth_throttle, tokens CASCADE`;
    await sql`TRUNCATE nodes, links, places, landmarks, suggestions, revisions, activity, sources, sync_ops, assets, asset_jobs, import_excerpts, search_misses RESTART IDENTITY CASCADE`;
    await sql`UPDATE settings SET world_seeded = false, theme = 'dark', island_style = 'golden'`;
    // a fresh database seeds (with fixtures, as dev / e2e) and sets the flag
    expect((await seedDatabase(db, { fixtures: true })).seeded).toBe(true);
    expect((await sql`SELECT world_seeded FROM settings WHERE id = 1`)[0]!.world_seeded).toBe(true);

    const dataDir = mkdtempSync(join(tmpdir(), 'atlas-wipe-'));
    try {
      const [user] = await sql`INSERT INTO users (username, password_hash) VALUES ('me', 'x') RETURNING id`;
      await sql`INSERT INTO sessions (id, user_id, csrf_token, expires_at) VALUES ('s1', ${user!.id}, 'c', now() + interval '1 day')`;
      await sql`INSERT INTO auth_throttle (key) VALUES ('ip:test')`;
      const t = io();
      expect(await runCli(['create-token', '--name', 'runner'], url, t.io)).toBe(0);
      // an attachment (row + chunk + bytes), a custom asset (row + glb/png), an import excerpt and a miss
      mkdirSync(join(dataDir, 'files'), { recursive: true });
      mkdirSync(join(dataDir, 'assets'), { recursive: true });
      const [att] = await sql`INSERT INTO attachments (node_id, filename, mime, size, sha256, storage_path) VALUES (${seedId('n1')}, 'a.pdf', 'application/pdf', 5, 'abc', 'files/x') RETURNING id`;
      await sql`INSERT INTO attachment_chunks (attachment_id, ordinal, text) VALUES (${att!.id}, 0, 'hello world')`;
      writeFileSync(join(dataDir, 'files', String(att!.id)), 'hello');
      await sql`INSERT INTO assets (kind, name, glb_path, preview_path, status) VALUES ('custom', 'hut', 'assets/h.glb', 'assets/h.png', 'ready')`;
      writeFileSync(join(dataDir, 'assets', 'h.glb'), 'glb!');
      writeFileSync(join(dataDir, 'assets', 'h.png'), 'png!');
      await sql`INSERT INTO import_excerpts (id, tool, session_id, at, project, role, text, text_hash) VALUES ('e1', 'codex', 's', now(), 'p', 'user', 'remember the tent', 'h1')`;
      await sql`INSERT INTO search_misses (query, actor) VALUES ('nothing', 'you')`;
      writeFileSync(join(dataDir, 'setup-code'), 'keep me');

      // dry run: prints counts, deletes nothing
      const dry = io();
      expect(await runCli(['wipe-world'], url, dry.io, { dataDir })).toBe(0);
      const text = dry.out.join('\n');
      expect(text).toMatch(/Dry run/);
      expect(text).toMatch(/nodes\s+\d+ rows/);
      expect(text).toMatch(/<data>\/files\s+1 files/);
      expect(text).toMatch(/<data>\/assets\s+2 files/);
      expect(Number((await sql`SELECT count(*)::int AS n FROM nodes`)[0]!.n)).toBeGreaterThan(10);
      expect(existsSync(join(dataDir, 'files', String(att!.id)))).toBe(true);

      const go = io();
      expect(await runCli(['wipe-world', '--yes'], url, go.io, { dataDir })).toBe(0);
      expect(go.out.join('\n')).toMatch(/Wiped the world/);
      for (const table of WORLD_TABLES) expect([table, Number((await sql.unsafe(`SELECT count(*)::int AS n FROM ${table}`))[0]!.n)]).toEqual([table, 0]);
      expect(readdirSync(join(dataDir, 'files'))).toEqual([]);
      expect(readdirSync(join(dataDir, 'assets'))).toEqual([]);
      expect(existsSync(join(dataDir, 'setup-code'))).toBe(true);
      // auth and settings untouched
      expect((await sql`SELECT count(*)::int AS n FROM users`)[0]!.n).toBe(1);
      expect((await sql`SELECT count(*)::int AS n FROM sessions`)[0]!.n).toBe(1);
      expect((await sql`SELECT count(*)::int AS n FROM auth_throttle`)[0]!.n).toBe(1);
      expect(await createServices(db).tokens.authenticate(t.out[0]!)).toMatchObject({ name: 'runner' });
      const [st] = await sql`SELECT theme, island_style, world_seeded FROM settings WHERE id = 1`;
      expect(st).toMatchObject({ theme: 'dark', island_style: 'golden', world_seeded: true });
      // a restart does not re-seed
      expect((await seedDatabase(db, { fixtures: true })).seeded).toBe(false);
      expect((await sql`SELECT count(*)::int AS n FROM nodes`)[0]!.n).toBe(0);
      // the app still answers on a blank world
      expect((await createServices(db).world.get()).places).toEqual([]);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
      await sql`UPDATE settings SET theme = 'system', island_style = 'auto'`;
    }
  });
});
