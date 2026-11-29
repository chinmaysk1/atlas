// The token-minting CLI (run inside the server container).
import { afterAll, describe, expect, it } from 'vitest';
import { createServices, migrate } from '@atlas/core';
import { runCli } from '../src/cli';
import { createDb } from '../src/db';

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
});
