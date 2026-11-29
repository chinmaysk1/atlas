// UI6 attachments against the PRODUCTION build behind the real server (its CSP, headers, Range, sessions):
// upload an image and a PDF, find the PDF by a word on page 2, show both inline in the app's own origin
// without a single CSP / frame refusal, delete + Undo, and the 5 GB warning flag in /api/health.
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { PNG_1X1, makePdf } from '../apps/server/test/fixtures';

const codeFile = join(process.env.ATLAS_E2E_DATA ?? join(tmpdir(), 'atlas-e2e-data'), 'setup-code.txt');
const PASSWORD = 'a long test password';

async function signIn(request: APIRequestContext, origin: string): Promise<string> {
  const me = await (await request.get('/api/me')).json();
  if (me.user) return me.csrfToken as string;
  const headers = { origin };
  if (me.setupRequired) {
    const r = await request.post('/api/setup', { headers, data: { setupCode: readFileSync(codeFile, 'utf8').trim(), username: 'tester', password: PASSWORD } });
    expect(r.status()).toBe(201);
  } else {
    const r = await request.post('/api/login', { headers, data: { username: 'tester', password: PASSWORD } });
    expect(r.ok()).toBe(true);
  }
  return (await (await request.get('/api/me')).json()).csrfToken as string;
}

test('attachments: upload, search by a word on page 2, inline viewers under the real CSP, delete + undo', async ({ page, baseURL }) => {
  test.setTimeout(120_000);
  const origin = new URL(baseURL!).origin;
  const request = page.context().request;
  const csrf = await signIn(request, origin);
  const w = { origin, 'x-csrf-token': csrf };

  const world = await (await request.get('/api/world')).json();
  const place = world.places.find((p: { kind: string }) => p.kind === 'place');
  const made = await request.post('/api/nodes', { headers: w, data: { kind: 'note', title: 'Trip planning (UI6 e2e)', parentId: place.id } });
  expect(made.status()).toBe(201);
  const noteId = (await made.json()).node.id as string;

  const up = async (name: string, mimeType: string, buffer: Buffer) => {
    const r = await request.post(`/api/nodes/${noteId}/attachments`, { headers: w, multipart: { file: { name, mimeType, buffer } } });
    expect(r.status(), await r.text()).toBe(201);
    return (await r.json()).attachment as { id: string; url: string; textStatus: string; kind: string };
  };
  const png = await up('photo.png', 'image/png', PNG_1X1);
  const pdf = await up('trip.pdf', 'application/pdf', makePdf(['Packing list for the summer', 'Remember the zebracrossing permit and the tent']));
  expect(png.kind).toBe('image');
  expect(pdf.kind).toBe('pdf');

  // the note's detail already lists them; the list route agrees
  const detail = await (await request.get(`/api/nodes/${noteId}?depth=0`)).json();
  expect(detail.attachments.map((a: { filename: string }) => a.filename).sort()).toEqual(['photo.png', 'trip.pdf']);

  // text is extracted in the background: search finds a word that is only on page 2
  await expect
    .poll(async () => ((await (await request.get(`/api/attachments/${pdf.id}`)).json()) as { textStatus: string }).textStatus, { timeout: 30_000 })
    .toBe('done');
  const hits = (await (await request.get('/api/search?q=zebracrossing')).json()).results as { id: string; hit?: string; attachment?: { id: string; page: number } }[];
  // this run's file (an earlier project on the same stack uploaded the same PDF to another note)
  const hit = hits.find((h) => h.hit === 'attachment' && h.attachment?.id === pdf.id)!;
  expect(hit, JSON.stringify(hits)).toBeTruthy();
  expect(hit.id).toBe(noteId);
  expect(hit.attachment).toMatchObject({ id: pdf.id, page: 2 });

  // Range (video seeking) and headers on the real server
  const part = await request.get(pdf.url, { headers: { range: 'bytes=0-9' } });
  expect(part.status()).toBe(206);
  expect(part.headers()['content-range']).toMatch(/^bytes 0-9\//);
  expect(part.headers()['x-frame-options']).toBe('SAMEORIGIN');
  expect(part.headers()['x-content-type-options']).toBe('nosniff');

  // inline viewers on the app's own page: image, PDF frame, video, audio; nothing may be refused
  const refused: string[] = [];
  page.on('console', (m) => {
    if (/Refused|Content Security Policy|blocked by/i.test(m.text())) refused.push(m.text());
  });
  const res = await page.goto('/');
  const csp = res!.headers()['content-security-policy']!;
  expect(csp).toMatch(/media-src [^;]*blob:/);
  expect(csp).toMatch(/frame-src [^;]*'self'/);
  await page.evaluate(
    ({ png, pdf }) => {
      (window as unknown as { violations: string[] }).violations = [];
      document.addEventListener('securitypolicyviolation', (e) => (window as unknown as { violations: string[] }).violations.push(`${e.violatedDirective} ${e.blockedURI}`));
      const img = Object.assign(document.createElement('img'), { src: png, id: 'v-img' });
      const frame = Object.assign(document.createElement('iframe'), { src: pdf, id: 'v-pdf' });
      const video = Object.assign(document.createElement('video'), { src: pdf, id: 'v-video' });
      document.body.append(img, frame, video);
    },
    { png: png.url, pdf: pdf.url },
  );
  await expect.poll(() => page.evaluate(() => (document.getElementById('v-img') as HTMLImageElement).naturalWidth), { timeout: 15_000 }).toBeGreaterThan(0);
  await page.waitForTimeout(1500); // let the frame and media element be fetched
  expect(await page.evaluate(() => (window as unknown as { violations: string[] }).violations)).toEqual([]);
  expect(refused).toEqual([]);

  // delete + Undo, and the storage numbers
  const del = await request.delete(`/api/attachments/${png.id}`, { headers: w });
  expect(del.status()).toBe(200);
  const delJson = await del.json();
  expect((await (await request.get(`/api/nodes/${noteId}/attachments`)).json()).attachments).toHaveLength(1);
  expect((await request.get(png.url)).status()).toBe(404);
  const undo = await request.post(`/api/activity/${delJson.activityId}/undo`, { headers: w });
  expect(undo.status()).toBe(200);
  expect((await (await request.get(`/api/nodes/${noteId}/attachments`)).json()).attachments).toHaveLength(2);
  expect((await request.get(png.url)).status()).toBe(200);
  const health = await (await request.get('/api/health')).json();
  expect(health.storage).toMatchObject({ warn: false });
  expect(health.storage.files).toBeGreaterThanOrEqual(2);
});
