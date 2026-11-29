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

  it('requeue-pending: dry run by default; --yes deletes only pending import/Canvas suggestions, re-queues their chat memories, prints Canvas refs', async () => {
    await migrate(sql);
    await sql`TRUNCATE nodes, suggestions, import_excerpts RESTART IDENTITY CASCADE`;
    const svc = createServices(db);
    const h = (n: number) => n.toString(16).padStart(64, '0');
    // two chat memories of one session (processed), one of another session (processed, untouched)
    for (const [n, session] of [[1, 's1'], [2, 's1'], [3, 's2']] as const)
      await sql`INSERT INTO import_excerpts (id, tool, session_id, at, project, role, text, text_hash, processed_at, claim_id)
        VALUES (${h(n)}, 'codex', ${session}, now(), 'p', 'user', ${'text ' + n}, ${'hash' + n}, now(), gen_random_uuid())`;
    const area = await svc.nodes.create({ kind: 'area', title: 'Projects', place: { x: 0, z: 0 } }, 'you');
    const insert = async (title: string, state: string, sourceRef: string | null, importExcerptId: string | null, by = 'runner') =>
      (await sql`INSERT INTO suggestions (op_json, title, source_ref, import_excerpt_id, created_by, state)
        VALUES (${JSON.stringify({ op: "create_node", node: { kind: "task", title, parentId: area.node.id } })}::jsonb, ${title}, ${sourceRef}, ${importExcerptId}, ${by}, ${state}) RETURNING id`)[0]!.id as string;
    const keep = [
      await insert('approved import', 'approved', 'codex:s1', h(1)),
      await insert('dismissed canvas', 'dismissed', 'canvas:assignment:1', null),
      await insert('user made', 'pending', null, null, 'you'),
      await insert('a link idea', 'pending', 'session-x', null, 'Claude'),
    ];
    const gone = [
      await insert('pending import', 'pending', 'codex:s1', h(2)),
      await insert('pending canvas A', 'pending', 'canvas:assignment:41', null),
      await insert('pending canvas B', 'pending', 'canvas:quiz:42', null),
    ];
    const dry = io();
    expect(await runCli(['requeue-pending'], url, dry.io)).toBe(0);
    const text = dry.out.join('\n');
    expect(text).toMatch(/Dry run/);
    expect(text).toMatch(/Would delete 3 pending suggestions; would re-queue 2 chat memories/);
    expect(text).toMatch(/canvas:assignment:41/);
    expect((await sql`SELECT count(*)::int AS n FROM suggestions`)[0]!.n).toBe(7);

    const go = io();
    expect(await runCli(['requeue-pending', '--yes'], url, go.io)).toBe(0);
    expect(go.out.join('\n')).toMatch(/Deleted 3 pending suggestions; re-queued 2 chat memories/);
    expect(go.out.filter((l) => /^\s+canvas:/.test(l)).map((l) => l.trim())).toEqual(['canvas:assignment:41', 'canvas:quiz:42']);
    const left = (await sql`SELECT id FROM suggestions`).map((r) => r.id);
    expect(left.sort()).toEqual([...keep].sort());
    for (const id of gone) expect(left).not.toContain(id);
    const ex = await sql`SELECT id, processed_at, claim_id FROM import_excerpts ORDER BY id`;
    expect(ex.map((r) => [r.processed_at === null, r.claim_id === null])).toEqual([[true, true], [true, true], [false, false]]);
    expect(await svc.imports.status()).toMatchObject({ pending: 2 });
  });

  it('apply-known-landmarks: dry run by default; --yes gives the live Cal Poly the campus set, drops the area job and moves a place off the campus', async () => {
    await migrate(sql);
    await sql`TRUNCATE nodes, links, places, landmarks, suggestions, revisions, activity, sources, sync_ops, assets, asset_jobs RESTART IDENTITY CASCADE`;
    const svc = createServices(db);
    // the live state before the rule: an approval-made Academics (AI model queued) → Cal Poly (no landmarks)
    // → CSC 4553 standing on the district's spot
    const area = await svc.nodes.create({ kind: 'area', title: 'Academics' }, 'you');
    const cp = await svc.nodes.create({ kind: 'district', title: 'Cal Poly', parentId: area.node.id }, 'you');
    await sql`DELETE FROM landmarks`;
    await sql`INSERT INTO asset_jobs (node_id, spec) VALUES (${area.node.id}, '{}'::jsonb)`;
    const csc = await svc.nodes.create({ kind: 'place', title: 'CSC 4553', parentId: cp.node.id }, 'you');
    const at = cp.place!;
    await sql`UPDATE places SET x = ${at.x + 40}, z = ${at.z + 30} WHERE node_id = ${csc.node.id}`;
    const state = async () => ({
      lms: Number((await sql`SELECT count(*)::int AS n FROM landmarks`)[0]!.n),
      areaJobs: Number((await sql`SELECT count(*)::int AS n FROM asset_jobs WHERE node_id = ${area.node.id}`)[0]!.n),
      csc: (await sql`SELECT x, z FROM places WHERE node_id = ${csc.node.id}`)[0] as { x: number; z: number },
    });
    const before = await state();

    const NL = String.fromCharCode(10);
    const dry = io();
    expect(await runCli(['apply-known-landmarks'], url, dry.io)).toBe(0);
    const text = dry.out.join(NL);
    expect(text).toMatch(/Dry run/);
    expect(text).toMatch(/would add 3/);
    expect(text).toMatch(/would drop 1/);
    expect(text).toMatch(/place "CSC 4553": \(/);
    expect(await state()).toEqual(before);

    const go = io();
    expect(await runCli(['apply-known-landmarks', '--yes'], url, go.io)).toBe(0);
    expect(go.out.join(NL)).toMatch(/added 3/);
    const after = await state();
    expect(after.lms).toBe(3);
    expect(after.areaJobs).toBe(0);
    expect(Math.hypot(after.csc.x - at.x, after.csc.z - at.z)).toBeGreaterThanOrEqual(260 + 80 + 10);
    const w = await svc.world.get();
    expect(w.places.find((p) => p.id === area.node.id)!.placeholder).toBe(false);
    expect(w.landmarks.map((l) => [l.asset, l.ownerId])).toEqual([['calpoly-campus', cp.node.id], ['stadium-bowl', cp.node.id], ['p-letter', cp.node.id]]);
    // the move is a normal map move (undoable activity)
    expect((await sql`SELECT summary FROM activity WHERE action = 'move'`).map((r) => r.summary)).toEqual(['moved “CSC 4553” on the map']);

    // a second run changes nothing
    const again = io();
    expect(await runCli(['apply-known-landmarks', '--yes'], url, again.io)).toBe(0);
    expect(again.out.join(NL)).toMatch(/already there/);
    expect(again.out.join(NL)).toMatch(/places: none on the landmarks/);
    expect(await state()).toEqual(after);
  });
});
