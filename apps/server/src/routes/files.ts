// Attachment routes: metadata (typed, from the contract registry), the streamed upload, and the bytes.
import type { Hono } from 'hono';
import type { RouteName, Services } from '@atlas/core';
import type { Env } from '../types';
import type { Extractor } from '../files/extract';
import { handleUpload, serveFile } from '../files/store';
import { register, reply, type Guards } from './register';

export function fileRoutes(api: Hono<Env>, guards: Guards, svc: Services, dataDir: string, extractor: Extractor) {
  const r = <K extends RouteName>(name: K, h: Parameters<typeof register<K>>[3]) => register(api, guards, name, h);

  r('listAttachments', async (_c, { params, query }) => {
    await svc.nodes.get(params.id, 0); // 404 for an unknown node
    return { attachments: await svc.attachments.list(params.id, query.deleted === '1') };
  });
  r('uploadAttachment', async (c, { params }) => {
    const { result, status } = await handleUpload(c, svc, dataDir, params.id, 'you', (res) => {
      if (res.attachment.textStatus === 'pending') void extractor.kick();
    });
    return reply(result, status);
  });
  r('getAttachment', async (_c, { params }) => svc.attachments.get(params.id));
  r('deleteAttachment', async (_c, { params }) => svc.attachments.delete(params.id));
  r('restoreAttachment', async (_c, { params }) => svc.attachments.restore(params.id));
  r('purgeAttachment', async (_c, { params }) => {
    await svc.attachments.purge(params.id);
    return { ok: true as const };
  });

  // the bytes (session cookie; <img>, <video>, <iframe> and downloads)
  api.get('/attachments/:id/file', guards.requireAuth, async (c) => {
    const id = c.req.param('id');
    if (!/^[0-9a-f-]{36}$/.test(id)) return c.json({ error: 'not_found' }, 404);
    const row = await svc.attachments.getStored(id);
    if (row.deletedAt) return c.json({ error: 'not_found', message: 'That attachment was deleted' }, 404);
    return serveFile(c, dataDir, row, c.req.query('download') === '1');
  });
}
