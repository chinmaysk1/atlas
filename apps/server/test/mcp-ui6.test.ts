// UI6 on the MCP side: replies stay small, attachments are listed and read in pieces, summaries, describe tools.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createClient, createEventBus, createServices, migrate, seedDatabase, seedId, type AtlasClient, type Services } from '@atlas/core';
import { createApp } from '../src/app';
import type { Config } from '../src/config';
import { createDb } from '../src/db';
import { SetupCode } from '../src/setup-code';
import { PNG_1X1, makePdf } from './fixtures';

const url = process.env.TEST_DATABASE_URL!;
const { sql, db } = createDb(url);
const dirs: string[] = [];
const ORIGIN = 'http://atlas.test';
const id = seedId;
const MAX = 16_000;
const base = { host: 'atlas.test', 'x-forwarded-for': '10.0.0.9', 'x-forwarded-proto': 'https' };

interface Rig {
  app: ReturnType<typeof createApp>;
  svc: Services;
  web: AtlasClient;
  connect: (name: string, scope?: 'full' | 'propose') => Promise<{ mcp: Client }>;
}

async function makeRig(): Promise<Rig> {
  await migrate(sql);
  await sql`TRUNCATE users, sessions, auth_throttle, tokens CASCADE`;
  await sql`TRUNCATE nodes, links, places, landmarks, suggestions, revisions, activity, sources, sync_ops, assets, asset_jobs, search_misses RESTART IDENTITY CASCADE`;
  await seedDatabase(db, { fixtures: true, again: true });
  const dataDir = mkdtempSync(join(tmpdir(), 'atlas-mcp6-'));
  dirs.push(dataDir);
  const setupCode = new SetupCode(dataDir);
  await setupCode.ensure();
  const config: Config = { databaseUrl: url, port: 0, dataDir, webDist: null, publicOrigin: null, cookieSecure: true, trustProxy: true, rateLimitPerMinute: 1000 };
  const svc = createServices(db, createEventBus());
  const app = createApp({ db, config, setupCode, services: svc });
  const setup = await app.request('/api/setup', {
    method: 'POST',
    headers: { ...base, origin: ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify({ setupCode: (await setupCode.read())!, username: 'chinmay', password: 'correct horse battery' }),
  });
  const cookie = (setup.headers.get('set-cookie') ?? '').split(';')[0]!;
  const web = createClient((u, init) => app.request(u, init), '', { validate: true, headers: { ...base, origin: ORIGIN, cookie } });
  return {
    app,
    svc,
    web,
    connect: async (name, scope = 'full') => {
      const t = await svc.tokens.create({ name, scope });
      const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
        fetch: async (input, init) => app.request(input as string, init),
        requestInit: { headers: { ...base, authorization: `Bearer ${t.secret}` } },
      });
      const mcp = new Client({ name: 'test', version: '1' });
      await mcp.connect(transport);
      return { mcp };
    },
  };
}

let rig: Rig;
beforeEach(async () => {
  rig = await makeRig();
});
afterAll(async () => {
  await sql.end();
  dirs.forEach((d) => rmSync(d, { recursive: true, force: true }));
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
async function call(mcp: Client, name: string, args: Record<string, unknown> = {}): Promise<{ isError: boolean; data: Json; text: string }> {
  const r = (await mcp.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text: string }[] };
  const text = r.content[0]!.text;
  let data: Json = text;
  try {
    data = JSON.parse(text);
  } catch {
    /* an error message */
  }
  return { isError: !!r.isError, data, text };
}

const lorem = (n: number, seed = 'lorem ipsum dolor sit amet') => Array.from({ length: n }, (_, i) => `${seed} ${i}`).join(' ');
const blob = (b: Buffer, t: string) => new Blob([new Uint8Array(b)], { type: t });

describe('small replies', () => {
  it('get_node cuts a long body at about 2k with truncated + more, and offset reads on', async () => {
    const body = lorem(30_000).slice(0, 190_000);
    const note = await rig.web.createNode({ kind: 'note', title: 'Huge note', bodyMd: body, parentId: id('spotter') });
    const { mcp } = await rig.connect('claude');
    const first = await call(mcp, 'get_node', { id: note.node.id });
    expect(first.text.length).toBeLessThan(MAX);
    expect(first.data.node.bodyMd.length).toBe(2000);
    expect(first.data.node).toMatchObject({ truncated: true, more: 2000, bodyLength: 190_000 });
    const second = await call(mcp, 'get_node', { id: note.node.id, offset: first.data.node.more });
    expect(second.data.node.bodyMd).toBe(body.slice(2000, 4000));
    expect(second.data.node.more).toBe(4000);
    const last = await call(mcp, 'get_node', { id: note.node.id, offset: 189_000 });
    expect(last.data.node.bodyMd.length).toBe(1000);
    expect(last.data.node.truncated).toBeUndefined();
    expect(last.data.node.more).toBeUndefined();
    const small = await rig.web.createNode({ kind: 'note', title: 'Small', bodyMd: 'just a line', parentId: id('spotter') });
    const s = await call(mcp, 'get_node', { id: small.node.id });
    expect(s.data.node).toMatchObject({ bodyMd: 'just a line', bodyLength: 11 });
    expect(s.data.node.truncated).toBeUndefined();
  });

  it('every read reply stays under ~4k tokens with a large fixture', async () => {
    const proj = await rig.web.createNode({ kind: 'project', title: 'Giant project', bodyMd: lorem(3000), parentId: id('spotter') });
    const kids: string[] = [];
    for (let i = 0; i < 150; i++) {
      const k = await rig.web.createNode({
        kind: i % 3 === 0 ? 'task' : 'note',
        title: `Giant item ${i} ${'x'.repeat(100)}`,
        bodyMd: `giant needle ${lorem(120)}`,
        parentId: proj.node.id,
      });
      kids.push(k.node.id);
    }
    for (let i = 0; i < 60; i++) await rig.web.createLink({ src: proj.node.id, dst: kids[i]!, kind: 'related', reason: lorem(40).slice(0, 480) });
    await rig.svc.nodes.setSummary(proj.node.id, lorem(120));
    const { mcp } = await rig.connect('claude');
    for (const [tool, args] of [
      ['get_node', { id: proj.node.id, depth: 3 }],
      ['get_context', { id: proj.node.id }],
      ['search', { query: 'giant needle', limit: 50 }],
      ['list_tasks', { under: proj.node.id, limit: 100 }],
      ['get_links', { id: proj.node.id }],
      ['get_world', {}],
      ['get_activity', { limit: 100 }],
      ['list_summary_candidates', { limit: 50 }],
    ] as const) {
      const r = await call(mcp, tool, args as Record<string, unknown>);
      expect(r.isError, tool).toBe(false);
      expect(r.text.length, tool).toBeLessThan(MAX);
    }
    const ctx = await call(mcp, 'get_context', { id: proj.node.id });
    expect(ctx.data.current.openTasks.length).toBeGreaterThan(0);
  });
});

describe('attachments for agents', () => {
  it('lists them without content and reads PDF pages, long text with a cursor, and image/video descriptions', async () => {
    const note = await rig.web.createNode({ kind: 'note', title: 'Reading list', parentId: id('spotter') });
    const pages = Array.from({ length: 12 }, (_, i) => `Page ${i + 1} about topic${i + 1}`);
    const pdf = await rig.web.uploadAttachment(note.node.id, blob(makePdf(pages), 'application/pdf'), { filename: 'book.pdf' });
    const longText = Array.from({ length: 400 }, (_, i) => `Line ${i}: ${lorem(30)}`).join('\n\n');
    const txt = await rig.web.uploadAttachment(note.node.id, blob(Buffer.from(longText), 'text/plain'), { filename: 'long.txt' });
    const png = await rig.web.uploadAttachment(note.node.id, blob(PNG_1X1, 'image/png'), { filename: 'board.png' });
    const mp4 = await rig.web.uploadAttachment(note.node.id, blob(Buffer.from('not really a video'), 'video/mp4'), { filename: 'clip.mp4' });
    await rig.app.extractor.idle();
    const { mcp } = await rig.connect('claude');

    const n = await call(mcp, 'get_node', { id: note.node.id });
    expect(n.data.attachments.map((a: Json) => a.filename).sort()).toEqual(['board.png', 'book.pdf', 'clip.mp4', 'long.txt']);
    expect(n.data.attachments.find((a: Json) => a.filename === 'book.pdf')).toMatchObject({ pages: 12, mime: 'application/pdf', text: 'readable' });
    expect(n.text).not.toContain('topic3');
    expect((await call(mcp, 'get_context', { id: note.node.id })).data.node.attachments).toHaveLength(4);

    const p = await call(mcp, 'read_attachment', { id: pdf.attachment.id, pages: '2-3' });
    expect(p.data.text).toContain('[page 2]');
    expect(p.data.text).toContain('topic3');
    expect(p.data.text).not.toContain('topic4');
    expect(p.data.pages).toEqual([2, 3]);
    expect((await call(mcp, 'read_attachment', { id: pdf.attachment.id, pages: '12' })).data.text).toContain('topic12');
    expect((await call(mcp, 'read_attachment', { id: pdf.attachment.id, pages: '5-2' })).isError).toBe(true);

    let cursor: number | undefined;
    let got = '';
    let calls = 0;
    do {
      const r = await call(mcp, 'read_attachment', { id: txt.attachment.id, cursor });
      expect(r.text.length).toBeLessThan(MAX);
      expect(r.data.text.length).toBeLessThanOrEqual(14_500);
      got += (got ? '\n\n' : '') + r.data.text;
      cursor = r.data.next ?? undefined;
      calls++;
    } while (cursor !== undefined && calls < 50);
    expect(calls).toBeGreaterThan(1);
    expect(got).toContain('Line 0:');
    expect(got).toContain('Line 399:');

    const before = await call(mcp, 'read_attachment', { id: png.attachment.id });
    expect(before.data.text).toBeUndefined();
    expect(before.data.note).toMatch(/No description yet/);
    await rig.svc.attachments.submitDescription(png.attachment.id, { description: 'A whiteboard with a sprint plan.', text: 'Sprint 4 kayak page' });
    const after = await call(mcp, 'read_attachment', { id: png.attachment.id });
    expect(after.data.description).toBe('A whiteboard with a sprint plan.');
    expect(after.data.text).toContain('kayak');
    const vid = await call(mcp, 'read_attachment', { id: mp4.attachment.id });
    expect(vid.data.attachment).toMatchObject({ filename: 'clip.mp4' });
    expect(vid.data.note).toMatch(/no speech transcription/i);
    const hit = (await call(mcp, 'search', { query: 'kayak' })).data.results.find((r: Json) => r.attachment);
    expect(hit.attachment).toMatchObject({ id: png.attachment.id, filename: 'board.png' });
    expect((await call(mcp, 'read_attachment', { id: '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b' })).isError).toBe(true);
  });

  it('describe tools: list the queue, submit, fail (any scope)', async () => {
    const note = await rig.web.createNode({ kind: 'note', title: 'Photos', parentId: id('spotter') });
    const a = await rig.web.uploadAttachment(note.node.id, blob(PNG_1X1, 'image/png'), { filename: 'a.png' });
    const b = await rig.web.uploadAttachment(note.node.id, blob(Buffer.concat([PNG_1X1, Buffer.from([1])]), 'image/png'), { filename: 'b.png' });
    const { mcp } = await rig.connect('runner', 'propose');
    const q = await call(mcp, 'list_describe_jobs');
    expect(q.data.jobs.map((j: Json) => j.filename)).toEqual(['a.png', 'b.png']);
    const sub = await call(mcp, 'submit_description', { id: a.attachment.id, description: 'A red dot.', pages: [{ page: 1, text: 'hello' }] });
    expect(sub.data).toMatchObject({ ok: true, describeStatus: 'done' });
    expect((await call(mcp, 'fail_describe', { id: b.attachment.id, error: 'corrupt' })).data.describeStatus).toBe('failed');
    expect((await call(mcp, 'list_describe_jobs')).data.jobs).toEqual([]);
    expect(await rig.web.getAttachment(a.attachment.id)).toMatchObject({ describeStatus: 'done', description: 'A red dot.' });
  });
});

describe('summaries', () => {
  it('get_context leads with it; candidates track changes; any scope sets one without a suggestion', async () => {
    const { mcp } = await rig.connect('runner', 'propose');
    const place = await rig.web.createNode({ kind: 'place', title: 'Quokka corner', parentId: id('spotter'), place: { x: 100, z: 100 } });
    const note = await rig.web.createNode({ kind: 'note', title: 'Quokka facts', bodyMd: 'They smile.', parentId: place.node.id });
    let cands = (await call(mcp, 'list_summary_candidates')).data.candidates as Json[];
    expect(cands.map((c) => c.id)).toContain(place.node.id);
    const before = (await rig.svc.suggestions.list('pending')).pendingCount;
    const set = await call(mcp, 'set_summary', { id: place.node.id, summary: 'Quokka corner holds facts about quokkas.' });
    expect(set.isError).toBe(false);
    expect((await rig.svc.suggestions.list('pending')).pendingCount).toBe(before);
    const ctx = await call(mcp, 'get_context', { id: place.node.id });
    expect(ctx.text.startsWith('{"node":{"summary":"Quokka corner holds facts about quokkas."')).toBe(true);
    expect(ctx.data.node.goal).toBeUndefined();
    expect((await rig.web.getNode(place.node.id)).node.summary).toBe('Quokka corner holds facts about quokkas.');
    expect((await rig.web.activity({ limit: 5 })).some((a) => /summary/i.test(a.summary))).toBe(false);
    cands = (await call(mcp, 'list_summary_candidates')).data.candidates;
    expect(cands.map((c) => c.id)).not.toContain(place.node.id);
    await rig.web.patchNode(note.node.id, { bodyMd: 'They smile a lot.' });
    cands = (await call(mcp, 'list_summary_candidates')).data.candidates;
    expect(cands.map((c) => c.id)).toContain(place.node.id);
    expect(cands.find((c) => c.id === place.node.id).summary).toContain('Quokka corner');
    expect((await rig.web.patchNode(place.node.id, { summary: 'Edited by hand.' })).node.summary).toBe('Edited by hand.');
  });
});
