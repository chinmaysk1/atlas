// Attachments end to end: streamed upload, limits, download with Range, text extraction (PDF pages, docx,
// txt), search, soft delete + Undo, dedupe, merge, purge, SSE and the runner's describe path.
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { Readable } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ApiError,
  createClient,
  createEventBus,
  createServices,
  migrate,
  seedDatabase,
  seedId,
  type AtlasClient,
  type Services,
  type SseEvent,
} from '@atlas/core';
import { createApp } from '../src/app';
import type { Config } from '../src/config';
import { createDb } from '../src/db';
import { SetupCode } from '../src/setup-code';
import { DOCX_MIME, PNG_1X1, makeDocx, makePdf } from './fixtures';

const url = process.env.TEST_DATABASE_URL!;
const { sql, db } = createDb(url);
const dirs: string[] = [];
const ORIGIN = 'http://atlas.test';
const id = seedId;
const base = { host: 'atlas.test', 'x-forwarded-for': '10.0.0.8', 'x-forwarded-proto': 'https' };

interface Rig {
  app: ReturnType<typeof createApp>;
  svc: Services;
  web: AtlasClient;
  dataDir: string;
  cookie: string;
  get: (path: string, headers?: Record<string, string>) => Promise<Response>;
  /** A note to hang files on. */
  noteId: string;
}

async function makeRig(): Promise<Rig> {
  await migrate(sql);
  await sql`TRUNCATE users, sessions, auth_throttle, tokens CASCADE`;
  await sql`TRUNCATE nodes, links, places, landmarks, suggestions, revisions, activity, sources, sync_ops, assets, asset_jobs, search_misses RESTART IDENTITY CASCADE`;
  await seedDatabase(db, { fixtures: true, again: true });
  const dataDir = mkdtempSync(join(tmpdir(), 'atlas-att-'));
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
  expect(setup.status).toBe(201);
  const cookie = (setup.headers.get('set-cookie') ?? '').split(';')[0]!;
  const web = createClient((u, init) => app.request(u, init), '', { validate: true, headers: { ...base, origin: ORIGIN, cookie } });
  const note = await web.createNode({ kind: 'note', title: 'Trip planning', parentId: id('spotter') });
  return {
    app,
    svc,
    web,
    dataDir,
    cookie,
    noteId: note.node.id,
    get: (path, headers = {}) => Promise.resolve(app.request(path, { headers: { ...base, cookie, ...headers } })),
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

const blob = (buf: Buffer, type: string) => new Blob([new Uint8Array(buf)], { type });
const upload = (name: string, buf: Buffer, type: string, nodeId = rig.noteId) => rig.web.uploadAttachment(nodeId, blob(buf, type), { filename: name });
const filesOnDisk = () => (existsSync(join(rig.dataDir, 'files')) ? readdirSync(join(rig.dataDir, 'files')) : []);
const settle = () => rig.app.extractor.idle();

describe('upload and download', () => {
  it('stores a file, lists it, returns it in the node detail, and serves it with ETag and Range', async () => {
    const r = await upload('photo.png', PNG_1X1, 'image/png');
    expect(r.created).toBe(true);
    expect(r.attachment).toMatchObject({ filename: 'photo.png', mime: 'image/png', kind: 'image', size: PNG_1X1.length, describeStatus: 'pending', textStatus: 'none', deletedAt: null });
    expect(r.attachment.url).toBe(`/api/attachments/${r.attachment.id}/file`);
    expect(r.attachment.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(filesOnDisk()).toEqual([r.attachment.id]);

    expect((await rig.web.listAttachments(rig.noteId)).map((a) => a.id)).toEqual([r.attachment.id]);
    const d = await rig.web.getNode(rig.noteId);
    expect(d.attachments?.map((a) => a.id)).toEqual([r.attachment.id]);
    const parent = await rig.web.getNode(id('spotter'));
    expect(parent.attachmentCounts?.[rig.noteId]).toBe(1);

    const full = await rig.get(r.attachment.url);
    expect(full.status).toBe(200);
    expect(Buffer.from(await full.arrayBuffer()).equals(PNG_1X1)).toBe(true);
    expect(full.headers.get('content-type')).toBe('image/png');
    expect(full.headers.get('content-disposition')).toContain('inline');
    expect(full.headers.get('x-content-type-options')).toBe('nosniff');
    expect(full.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    expect(full.headers.get('accept-ranges')).toBe('bytes');
    const etag = full.headers.get('etag')!;
    expect((await rig.get(r.attachment.url, { 'if-none-match': etag })).status).toBe(304);

    const dl = await rig.get(`${r.attachment.url}?download=1`);
    expect(dl.headers.get('content-disposition')).toContain('attachment');
    await dl.arrayBuffer();

    const part = await rig.get(r.attachment.url, { range: 'bytes=2-5' });
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe(`bytes 2-5/${PNG_1X1.length}`);
    expect(Buffer.from(await part.arrayBuffer()).equals(PNG_1X1.subarray(2, 6))).toBe(true);
    const tail = await rig.get(r.attachment.url, { range: 'bytes=-4' });
    expect(Buffer.from(await tail.arrayBuffer()).equals(PNG_1X1.subarray(PNG_1X1.length - 4))).toBe(true);
    const bad = await rig.get(r.attachment.url, { range: `bytes=${PNG_1X1.length + 10}-` });
    expect(bad.status).toBe(416);
  });

  it('needs a session, a live node and a file', async () => {
    const r = await upload('a.png', PNG_1X1, 'image/png');
    expect((await rig.app.request(r.attachment.url, { headers: base })).status).toBe(401);
    await expect(rig.web.uploadAttachment('0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b', blob(PNG_1X1, 'image/png'), { filename: 'x.png' })).rejects.toMatchObject({ status: 404 });
    const empty = await rig.app.request(`/api/nodes/${rig.noteId}/attachments`, {
      method: 'POST',
      headers: { ...base, origin: ORIGIN, cookie: rig.cookie, 'x-csrf-token': rig.web.csrfToken! },
      body: new FormData(),
    });
    expect(empty.status).toBe(400);
    expect(((await empty.json()) as { error: string }).error).toBe('no_file');
    await rig.web.deleteNode(rig.noteId);
    await expect(upload('b.png', PNG_1X1, 'image/png')).rejects.toMatchObject({ status: 409 });
  });

  it('checks size before sending and recognizes videos by filename when the MIME type is missing', async () => {
    for (const [name, type, size, limit] of [
      ['big.png', 'image/png', 100 * 1024 ** 2 + 1, '100 MB (1 GB for video)'],
      ['big.mov', '', 1024 ** 3 + 1, '1 GB'],
    ] as const) {
      const blob = { size, type } as Blob;
      const error = await rig.web.uploadAttachment(rig.noteId, blob, { filename: name }).catch((err) => err);
      expect(error).toBeInstanceOf(ApiError);
      expect(error).toMatchObject({ status: 413, code: 'too_large', message: `That file is too large. The limit is ${limit}.` });
    }
    expect(filesOnDisk()).toEqual([]);
  });

  it('does not add the same bytes twice to one node, but allows it on another', async () => {
    const a = await upload('one.png', PNG_1X1, 'image/png');
    const b = await upload('two.png', PNG_1X1, 'image/png');
    expect(b.created).toBe(false);
    expect(b.attachment.id).toBe(a.attachment.id);
    expect(filesOnDisk()).toEqual([a.attachment.id]);
    const other = await rig.web.createNode({ kind: 'note', title: 'Other', parentId: id('spotter') });
    const c = await upload('one.png', PNG_1X1, 'image/png', other.node.id);
    expect(c.created).toBe(true);
    expect(filesOnDisk()).toHaveLength(2);
  });

  it('never serves html inline', async () => {
    const r = await upload('page.html', Buffer.from('<script>alert(1)</script>'), 'text/html');
    const res = await rig.get(r.attachment.url);
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
    expect(res.headers.get('content-disposition')).toContain('attachment');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    await res.arrayBuffer();
    const svg = await upload('x.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/svg+xml');
    const s = await rig.get(svg.attachment.url);
    expect(s.headers.get('content-security-policy')).toContain('sandbox');
    await s.arrayBuffer();
  });

  it('allows inline media and PDF frames in the CSP', async () => {
    const res = await rig.get('/api/health');
    const csp = res.headers.get('content-security-policy')!;
    expect(csp).toMatch(/media-src [^;]*blob:/);
    expect(csp).toMatch(/frame-src [^;]*'self'/);
    expect(((await res.json()) as { storage: unknown }).storage).toMatchObject({ bytes: 0, files: 0, warn: false });
  });
});

describe('extraction and search', () => {
  it('extracts a PDF per page and finds a word from page 2 in search', async () => {
    const pdf = makePdf(['Packing list for the summer', 'Remember the zebracrossing permit and the tent']);
    const r = await upload('trip.pdf', pdf, 'application/pdf');
    expect(r.attachment).toMatchObject({ kind: 'pdf', textStatus: 'pending' });
    await settle();
    const done = await rig.web.getAttachment(r.attachment.id);
    expect(done).toMatchObject({ textStatus: 'done', pageCount: 2, describeStatus: 'none' });

    const hits = await rig.web.search('zebracrossing');
    const hit = hits.find((h) => h.hit === 'attachment')!;
    expect(hit).toBeTruthy();
    expect(hit.id).toBe(rig.noteId);
    expect(hit.title).toBe('Trip planning');
    expect(hit.attachment).toMatchObject({ id: r.attachment.id, filename: 'trip.pdf', page: 2 });
    expect(hit.snippet.toLowerCase()).toContain('zebracrossing');
    expect(hit.placeId).toBe(id('spotter'));
    // prefix works like for notes, and the file name is searchable
    expect((await rig.web.search('zebracro')).some((h) => h.hit === 'attachment')).toBe(true);
    expect((await rig.web.search('trip.pdf')).some((h) => h.attachment?.filename === 'trip.pdf')).toBe(true);
    // the other page is page 1
    const p1 = (await rig.web.search('packing')).find((h) => h.hit === 'attachment');
    expect(p1?.attachment?.page).toBe(1);
    // opt out
    expect((await rig.web.search('zebracrossing', { attachments: false })).length).toBe(0);
    // deleted files and deleted nodes are not found
    await rig.web.deleteAttachment(r.attachment.id);
    expect((await rig.web.search('zebracrossing')).length).toBe(0);
    await rig.web.restoreAttachment(r.attachment.id);
    expect((await rig.web.search('zebracrossing')).length).toBe(1);
    await rig.web.deleteNode(rig.noteId);
    expect((await rig.web.search('zebracrossing')).length).toBe(0);
  });

  it('a PDF without a text layer is text none + describe pending', async () => {
    const r = await upload('scan.pdf', makePdf(['', '']), 'application/pdf');
    await settle();
    const a = await rig.web.getAttachment(r.attachment.id);
    expect(a).toMatchObject({ textStatus: 'none', describeStatus: 'pending', pageCount: 2 });
  });

  it('extracts docx and plain text, and chunks long text on paragraph boundaries', async () => {
    const docx = await upload('notes.docx', await makeDocx(['Quarterly review of the quokka project', 'Second paragraph about marmalade']), DOCX_MIME);
    const para = Array.from({ length: 60 }, (_, i) => `Paragraph ${i} talks about gardening and compost ${'lorem ipsum '.repeat(12)}`).join('\n\n');
    const txt = await upload('log.txt', Buffer.from(`${para}\n\nThe final paragraph mentions an ocelot.`), 'text/plain');
    await upload('data.csv', Buffer.from('name,animal\nsam,narwhal\n'), 'text/csv');
    await settle();
    expect((await rig.web.getAttachment(docx.attachment.id)).textStatus).toBe('done');
    expect((await rig.web.search('quokka')).find((h) => h.hit === 'attachment')?.attachment?.filename).toBe('notes.docx');
    expect((await rig.web.search('ocelot')).find((h) => h.hit === 'attachment')?.attachment?.filename).toBe('log.txt');
    expect((await rig.web.search('narwhal')).find((h) => h.hit === 'attachment')?.attachment?.filename).toBe('data.csv');
    const read = await rig.svc.attachments.read(txt.attachment.id);
    expect(read.totalChunks).toBeGreaterThan(3);
    for (const c of read.chunks) expect(c.text.length).toBeLessThanOrEqual(2000);
    expect(read.chunks.every((c) => c.page === null)).toBe(true);
    // a corrupt file fails cleanly
    const bad = await upload('broken.pdf', Buffer.from('not really a pdf'), 'application/pdf');
    await settle();
    expect((await rig.web.getAttachment(bad.attachment.id)).textStatus).toBe('failed');
  });

  it('logs searches that found nothing (a longer query replaces its own prefix)', async () => {
    await rig.web.search('xyzzyq');
    await rig.web.search('xy'); // too short: not logged
    await rig.web.search('plugh');
    await rig.web.search('plughtastic');
    await rig.web.search('voice'); // has results
    const misses = await rig.web.searchMisses();
    expect(misses.map((m) => m.query).sort()).toEqual(['plughtastic', 'xyzzyq']);
    expect(misses[0]!.actor).toBe('you');
  });
});

describe('delete, restore, undo, merge, purge', () => {
  it('soft deletes with Undo through the activity log, and restores', async () => {
    const r = await upload('photo.png', PNG_1X1, 'image/png');
    expect(r.activityId).toBeTruthy();
    const del = await rig.web.deleteAttachment(r.attachment.id);
    expect(del.attachment.deletedAt).not.toBeNull();
    expect(await rig.web.listAttachments(rig.noteId)).toEqual([]);
    expect((await rig.web.listAttachments(rig.noteId, { deleted: true })).length).toBe(1);
    expect((await rig.get(r.attachment.url)).status).toBe(404);
    const undo = await rig.web.undo(del.activityId!);
    expect(undo.undone.summary).toMatch(/removed attachment/);
    expect((await rig.web.listAttachments(rig.noteId)).length).toBe(1);
    expect((await rig.get(r.attachment.url)).status).toBe(200);
    // undoing the upload takes it away again
    await rig.web.undo(r.activityId!);
    expect(await rig.web.listAttachments(rig.noteId)).toEqual([]);
    const back = await rig.web.restoreAttachment(r.attachment.id);
    expect(back.attachment.deletedAt).toBeNull();
    const acts = await rig.web.activity({ limit: 10 });
    expect(acts.some((a) => a.action === 'attach' && a.summary.includes('photo.png'))).toBe(true);
  });

  it('purge removes the row and the file, only for trashed attachments', async () => {
    const r = await upload('photo.png', PNG_1X1, 'image/png');
    await expect(rig.web.purgeAttachment(r.attachment.id)).rejects.toMatchObject({ status: 409, code: 'not_deleted' });
    await rig.web.deleteAttachment(r.attachment.id);
    await rig.web.purgeAttachment(r.attachment.id);
    expect(filesOnDisk()).toEqual([]);
    await expect(rig.web.getAttachment(r.attachment.id)).rejects.toMatchObject({ status: 404 });
  });

  it('purging a node removes its attachments and files', async () => {
    const a = await upload('photo.png', PNG_1X1, 'image/png');
    const pdf = await upload('trip.pdf', makePdf(['hello there']), 'application/pdf');
    await settle();
    expect(filesOnDisk().sort()).toEqual([a.attachment.id, pdf.attachment.id].sort());
    await rig.svc.nodes.delete(rig.noteId);
    await rig.svc.nodes.purge(rig.noteId);
    expect(filesOnDisk()).toEqual([]);
    const left = await sql`SELECT count(*)::int AS n FROM attachments`;
    expect(left[0]!.n).toBe(0);
    const chunks = await sql`SELECT count(*)::int AS n FROM attachment_chunks`;
    expect(chunks[0]!.n).toBe(0);
  });

  it('merging notes moves the attachments, and Undo moves them back', async () => {
    const other = await rig.web.createNode({ kind: 'note', title: 'Trip planning (copy)', parentId: id('spotter') });
    const a = await upload('photo.png', PNG_1X1, 'image/png', other.node.id);
    const m = await rig.web.mergeNodes(rig.noteId, [other.node.id]);
    expect((await rig.web.listAttachments(rig.noteId)).map((x) => x.id)).toEqual([a.attachment.id]);
    await rig.web.undo(m.activityId!);
    expect((await rig.web.listAttachments(other.node.id)).map((x) => x.id)).toEqual([a.attachment.id]);
    expect(await rig.web.listAttachments(rig.noteId)).toEqual([]);
  });
});

describe('live events, storage and the describe path', () => {
  it('pushes attachment events (created, updated when text is ready, deleted, restored)', async () => {
    const events: SseEvent[] = [];
    const stop = rig.web.subscribe((e) => events.push(e), { validate: true });
    await new Promise((r) => setTimeout(r, 50));
    const r = await upload('trip.pdf', makePdf(['hello events']), 'application/pdf');
    await settle();
    await rig.web.deleteAttachment(r.attachment.id);
    await rig.web.restoreAttachment(r.attachment.id);
    await new Promise((r2) => setTimeout(r2, 50));
    stop();
    const ops = events.filter((e) => e.type === 'attachment').map((e) => (e as Extract<SseEvent, { type: 'attachment' }>).op);
    expect(ops).toEqual(['created', 'updated', 'deleted', 'restored']);
  });

  it('reports storage use and warns above 5 GB', async () => {
    await upload('photo.png', PNG_1X1, 'image/png');
    const s = await rig.web.storage();
    expect(s).toMatchObject({ bytes: PNG_1X1.length, files: 1, warn: false });
    await sql`UPDATE attachments SET size = ${6 * 1024 ** 3}`;
    expect((await rig.web.storage())?.warn).toBe(true);
  });

  it('describe: an image gets a description and text that search finds; the runner downloads with its token', async () => {
    const r = await upload('whiteboard.png', PNG_1X1, 'image/png');
    const queue = await rig.svc.attachments.describeQueue();
    expect(queue.map((q) => q.id)).toEqual([r.attachment.id]);
    const done = await rig.svc.attachments.submitDescription(r.attachment.id, {
      description: 'A whiteboard with a sprint plan drawn on it.',
      text: 'Sprint 4: ship the kayak booking page',
    });
    expect(done).toMatchObject({ describeStatus: 'done', description: 'A whiteboard with a sprint plan drawn on it.' });
    const hit = (await rig.web.search('kayak')).find((h) => h.hit === 'attachment');
    expect(hit?.attachment?.id).toBe(r.attachment.id);
    expect((await rig.web.search('whiteboard sprint plan')).some((h) => h.hit === 'attachment')).toBe(true);
    // running it again replaces the old description chunks
    await rig.svc.attachments.submitDescription(r.attachment.id, { description: 'A photo of a lake.' });
    expect((await rig.web.search('kayak')).some((h) => h.hit === 'attachment')).toBe(false);

    const tok = await rig.svc.tokens.create({ name: 'runner', scope: 'propose' });
    const dl = await rig.app.request(`/agent-files/${r.attachment.id}`, { headers: { ...base, authorization: `Bearer ${tok.secret}` } });
    expect(dl.status).toBe(200);
    expect(Buffer.from(await dl.arrayBuffer()).equals(PNG_1X1)).toBe(true);
    expect((await rig.app.request(`/agent-files/${r.attachment.id}`, { headers: { ...base, cookie: rig.cookie } })).status).toBe(401);
  });
});

describe('over a real socket', () => {
  it.each([
    { name: 'big.png', mime: 'image/png', kind: 'image', bytes: 100 * 1024 ** 2, status: 201 },
    { name: 'big.png', mime: 'image/png', kind: 'image', bytes: 100 * 1024 ** 2 + 1, status: 413 },
    { name: 'big.mp4', mime: 'application/octet-stream', kind: 'video', bytes: 1024 ** 3, status: 201 },
    { name: 'big.mp4', mime: 'video/mp4', kind: 'video', bytes: 1024 ** 3 + 1, status: 413 },
  ])('streams $name ($bytes bytes) and responds with $status', async ({ name, mime, kind, bytes, status }) => {
    const { serve } = await import('@hono/node-server');
    const server = await new Promise<ReturnType<typeof serve>>((ok) => {
      const s = serve({ fetch: rig.app.fetch, port: 0, hostname: '127.0.0.1' }, () => ok(s));
    });
    try {
      const port = (server.address() as { port: number }).port;
      const origin = `http://127.0.0.1:${port}`;
      // the app checks Origin against Host: use the real host for this client
      const headers = { origin, cookie: rig.cookie, 'x-csrf-token': rig.web.csrfToken! };
      const boundary = '----atlasboundary';
      const chunk = Buffer.alloc(1024 * 1024, 7);
      async function* body() {
        yield Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: ${mime}\r\n\r\n`);
        for (let sent = 0; sent < bytes; sent += chunk.length) yield chunk.subarray(0, Math.min(chunk.length, bytes - sent));
        yield Buffer.from(`\r\n--${boundary}--\r\n`);
      }
      const res = await fetch(`${origin}/api/nodes/${rig.noteId}/attachments`, {
        method: 'POST',
        headers: { ...headers, 'content-type': `multipart/form-data; boundary=${boundary}` },
        body: Readable.from(body()) as never,
        duplex: 'half',
      } as RequestInit);
      expect(res.status).toBe(status);
      if (status === 413) {
        expect(await res.json()).toMatchObject({ error: 'too_large' });
        expect(filesOnDisk()).toEqual([]);
        return;
      }
      const att = ((await res.json()) as { attachment: { id: string; size: number; kind: string } }).attachment;
      expect(att).toMatchObject({ size: bytes, kind });
      const part = await fetch(`${origin}/api/attachments/${att.id}/file`, { headers: { cookie: rig.cookie, range: 'bytes=1000-1999' } });
      expect(part.status).toBe(206);
      expect(part.headers.get('content-range')).toBe(`bytes 1000-1999/${bytes}`);
      expect(Buffer.from(await part.arrayBuffer()).equals(Buffer.alloc(1000, 7))).toBe(true);
    } finally {
      (server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
      server.close();
    }
  }, 120_000);
});
