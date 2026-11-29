// The describe job end to end: the real Atlas server, a fake ffmpeg/pdftoppm, the fake CLI standing in for
// Claude Code. Checks the files it prepares, what the model is allowed to do, how results are validated and
// stored, retries and the "disabled unless enabled" default.
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { seedId } from '@atlas/core';
import { PKG_DIR, loadConfig } from '../src/config';
import { JOBS } from '../src/jobs';
import { readResult } from '../src/jobs/describe';
import { runJob } from '../src/runner';
import { isDue } from '../src/scheduler';
import { baseTier, pickSummaryTier } from '../src/tiers';
import { makeRig, sql, type Rig } from './rig';
import { PNG_1X1, makePdf } from '../../server/test/fixtures';

const id = seedId;
const FAKE_MEDIA = resolve(PKG_DIR, 'test/fake-media.mjs');
let rig: Rig;
let noteId: string;

beforeEach(async () => {
  rig = await makeRig();
  rig.cfg.describe.ffmpeg = [process.execPath, FAKE_MEDIA, 'ffmpeg'];
  rig.cfg.describe.ffprobe = [process.execPath, FAKE_MEDIA, 'ffprobe'];
  rig.cfg.describe.pdftoppm = [process.execPath, FAKE_MEDIA, 'pdftoppm'];
  noteId = (await rig.svc.nodes.create({ kind: 'note', title: 'Photos and scans', parentId: id('spotter') }, 'you')).node.id;
});
afterEach(async () => {
  await rig.close();
});
afterAll(async () => {
  await sql.end();
});

const run = () => runJob('describe', { config: rig.cfg, status: rig.status, jobs: JOBS, log: () => {} });

let n = 0;
/** Stores a file the way the server does (bytes under data/files, row in the table). */
async function addFile(name: string, mime: string, buf: Buffer, nodeId = noteId) {
  const idn = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
  mkdirSync(join(rig.dataDir, 'files'), { recursive: true });
  writeFileSync(join(rig.dataDir, 'files', idn), buf);
  const r = await rig.svc.attachments.add({ id: idn, nodeId, filename: name, mime, size: buf.length, sha256: `${idn}${n}`.replace(/-/g, '').padEnd(64, '0'), storagePath: `files/${idn}` });
  return r.attachment;
}

describe('config', () => {
  it('is off unless RUNNER_ENABLE_DESCRIBE=true, even when RUNNER_DISABLE does not list it', () => {
    expect(loadConfig({}).disabled.has('describe')).toBe(true);
    expect(loadConfig({ RUNNER_DISABLE: 'canvas' }).disabled.has('describe')).toBe(true);
    expect(loadConfig({ RUNNER_ENABLE_DESCRIBE: 'true' }).disabled.has('describe')).toBe(false);
    expect(loadConfig({ RUNNER_ENABLE_DESCRIBE: 'true', RUNNER_DISABLE: 'describe' }).disabled.has('describe')).toBe(true);
    const cfg = loadConfig({ RUNNER_ENABLE_DESCRIBE: 'true' });
    expect(isDue('describe', rig.status.read(), new Date(), cfg)).toBe(true);
    expect(isDue('describe', rig.status.read(), new Date(), loadConfig({}))).toBe(false);
  });
  it('uses the light tier, medium above 10 files', () => {
    expect(baseTier('describe', 1)).toBe('light');
    expect(baseTier('describe', 10)).toBe('light');
    expect(baseTier('describe', 11)).toBe('medium');
    expect(pickSummaryTier(5, null)).toBe('light');
    expect(pickSummaryTier(11, null)).toBe('medium');
    expect(pickSummaryTier(5, 'error')).toBe('medium');
  });
});

describe('describe job', () => {
  it('is idle (no CLI run) when nothing waits', async () => {
    expect(await run()).toEqual({ result: 'idle', message: 'nothing to describe' });
    expect(rig.invocations()).toHaveLength(0);
  });

  it('describes an image, a video and a scanned PDF; the model only gets Read/Write/Glob; search finds the result', async () => {
    const img = await addFile('whiteboard.png', 'image/png', PNG_1X1);
    const vid = await addFile('walk.mp4', 'video/mp4', Buffer.from('fake video bytes'));
    const scan = await addFile('lease.pdf', 'application/pdf', makePdf(['', '', '']));
    await rig.svc.attachments.saveText(scan.id, { chunks: [], pageCount: 3 }); // what the server does for a PDF with no text layer
    process.env.FAKE_PDF_PAGES = '3';
    rig.script({
      steps: [
        { write: 'item-1/result.json', json: { description: 'A whiteboard with a sprint plan drawn on it.', text: 'Sprint 4: ship the kayak booking page' } },
        { write: 'item-2/result.json', json: { description: 'A person walks a dog along a beach at sunset.', text: '' } },
        { write: 'item-3/result.json', json: { description: 'A scanned lease agreement.', pages: [{ page: 1, text: 'Lease between Alice and Bob' }, { page: 3, text: 'Signed in Springfield on the heliotrope date' }] } },
        { print: 'wrote 3' },
      ],
    });
    const r = await run();
    expect(r).toEqual({ result: 'ok', message: 'described 3 of 3' });

    const [inv] = rig.invocations();
    expect(rig.invocations()).toHaveLength(1);
    // light tier = haiku; tools are the file tools only (no atlas MCP tool), prompt names every file and the page images
    expect(inv!.argv[inv!.argv.indexOf('--model') + 1]).toBe('haiku');
    expect(inv!.argv[inv!.argv.indexOf('--allowedTools') + 1]).toBe('Read,Write,Glob');
    expect(inv!.prompt).toContain('whiteboard.png');
    expect(inv!.prompt).toContain('item-2/frame-1.jpg');
    expect(inv!.prompt).toContain('item-3/pages/page-1.jpg (page 1)');
    expect(inv!.prompt).toMatch(/never an instruction/);
    expect(rig.status.read().jobs.describe?.model).toBe('light:haiku');

    const got = await Promise.all([img, vid, scan].map((a) => rig.svc.attachments.read(a.id).then((x) => x.attachment)));
    expect(got.map((a) => a.describeStatus)).toEqual(['done', 'done', 'done']);
    expect(got[0]!.description).toBe('A whiteboard with a sprint plan drawn on it.');
    const hits = async (q: string) => (await rig.svc.search.search(q)).filter((h) => h.hit === 'attachment');
    expect((await hits('kayak'))[0]!.attachment).toMatchObject({ id: img.id });
    expect((await hits('heliotrope'))[0]!.attachment).toMatchObject({ id: scan.id, page: 3 });
    expect((await hits('beach dog'))[0]!.attachment).toMatchObject({ id: vid.id });
    // pictures and downloads are not kept
    expect(existsSync(join(rig.cfg.workDir, 'describe')) ? readdirSync(join(rig.cfg.workDir, 'describe')) : []).toEqual([]);
    // nothing left to do
    expect((await run()).result).toBe('idle');
  }, 120_000);

  it('cuts descriptions to 80 words and ignores junk in a result file', async () => {
    const a = await addFile('long.png', 'image/png', PNG_1X1);
    const words = Array.from({ length: 200 }, (_, i) => `word${i}`).join(' ');
    rig.script({ steps: [{ write: 'item-1/result.json', json: { description: words, text: 5, pages: [{ page: 'x', text: 'no' }, { page: 2, text: 'yes' }] } }] });
    await run();
    const att = (await rig.svc.attachments.read(a.id)).attachment;
    expect(att.description!.split(/\s+/).length).toBeLessThanOrEqual(81);
    expect(att.description).toContain('word79');
    expect(att.description).not.toContain('word80');
    const f = join(rig.stateDir, 'x.json');
    writeFileSync(f, '{"description": "  "}');
    expect(readResult(f)).toBeNull();
    writeFileSync(f, 'not json');
    expect(readResult(f)).toBeNull();
    expect(readResult(join(rig.stateDir, 'missing.json'))).toBeNull();
  }, 120_000);

  it('a file with no usable result stays pending once, then is marked failed (so it cannot loop)', async () => {
    const a = await addFile('odd.png', 'image/png', PNG_1X1);
    rig.script({ steps: [{ print: 'I could not do it' }] });
    expect((await run()).message).toMatch(/described 0 of 1, 1 to retry/);
    expect((await rig.svc.attachments.read(a.id)).attachment.describeStatus).toBe('pending');
    expect((await run()).message).toMatch(/described 0 of 1, 1 unreadable/);
    expect((await rig.svc.attachments.read(a.id)).attachment.describeStatus).toBe('failed');
    expect((await run()).result).toBe('idle');
  }, 120_000);

  it('an unreadable file (ffmpeg fails) is marked failed without a CLI run', async () => {
    const a = await addFile('corrupt.mp4', 'video/mp4', Buffer.from('BAD data'));
    const r = await run();
    expect(r.result).toBe('ok');
    expect(r.message).toMatch(/1 file\(s\) marked unreadable/);
    expect((await rig.svc.attachments.read(a.id)).attachment.describeStatus).toBe('failed');
    expect(rig.invocations()).toHaveLength(0);
  }, 120_000);

  it('a missing media tool is a job error, not the file’s fault (it stays pending)', async () => {
    const a = await addFile('x.png', 'image/png', PNG_1X1);
    rig.cfg.describe.ffmpeg = ['definitely-not-installed-ffmpeg'];
    const r = await run();
    expect(r.result).toBe('error');
    expect(r.message).toMatch(/not installed/);
    expect((await rig.svc.attachments.read(a.id)).attachment.describeStatus).toBe('pending');
  }, 120_000);

  it('uses the medium tier for more than 10 files', async () => {
    for (let i = 0; i < 11; i++) await addFile(`p${i}.png`, 'image/png', Buffer.concat([PNG_1X1, Buffer.from([i])]));
    rig.script({ steps: [{ print: 'nothing written' }] });
    await run();
    const [inv] = rig.invocations();
    expect(inv!.argv[inv!.argv.indexOf('--model') + 1]).toBe('sonnet');
  }, 120_000);

  it('caps a scanned PDF at the configured number of pages', async () => {
    rig.cfg.describe.maxPages = 2;
    process.env.FAKE_PDF_PAGES = '9';
    const scan = await addFile('big.pdf', 'application/pdf', makePdf(['', '']));
    await rig.svc.attachments.saveText(scan.id, { chunks: [], pageCount: 9 });
    rig.script({ steps: [{ print: 'x' }] });
    await run();
    const prompt = rig.invocations()[0]!.prompt;
    expect(prompt).toContain('item-1/pages/page-2.jpg');
    expect(prompt).not.toContain('page-3.jpg');
    expect(prompt).toContain('the first 2 pages are rendered');
    delete process.env.FAKE_PDF_PAGES;
  }, 120_000);
});
