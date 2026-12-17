// REST routes that only call the shared services (packages/core/src/services).
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Hono } from 'hono';
import type { RouteName, Services } from '@atlas/core';
import type { Env } from '../types';
import { register, reply, type Guards } from './register';

export function brainRoutes(api: Hono<Env>, guards: Guards, svc: Services, dataDir = process.env.DATA_DIR ?? '/data') {
  const r = <K extends RouteName>(name: K, h: Parameters<typeof register<K>>[3]) => register(api, guards, name, h);

  r('world', async () => svc.world.get());

  r('listNodes', async (_c, { query }) => svc.nodes.list(query));
  r('getNode', async (_c, { params, query }) => svc.nodes.get(params.id, query.depth ?? 1));
  r('createNode', async (_c, { body }) => reply(await svc.nodes.create(body), 201));
  r('mergeNodes', async (_c, { body }) => svc.nodes.merge(body));
  r('patchNode', async (_c, { params, body }) => svc.nodes.update(params.id, body));
  r('moveNode', async (_c, { params, body }) => svc.nodes.move(params.id, body));
  r('deleteNode', async (_c, { params }) => svc.nodes.delete(params.id));
  r('addLocation', async (_c, { params, body }) => svc.nodes.addLocation(params.id, body));
  r('updateLocation', async (_c, { params, body }) => svc.nodes.updateLocation(params.id, params.loc, body));
  r('removeLocation', async (_c, { params }) => svc.nodes.removeLocation(params.id, params.loc));
  r('restoreNode', async (_c, { params }) => svc.nodes.restore(params.id));
  r('listRevisions', async (_c, { params }) => ({ revisions: await svc.nodes.revisions(params.id) }));
  r('restoreRevision', async (_c, { params }) => svc.nodes.revert(params.id, params.rev));

  r('createLink', async (_c, { body }) => {
    const res = await svc.links.create(body);
    return reply(res, res.created ? 201 : 200);
  });
  r('deleteLink', async (_c, { params }) => svc.links.delete(params.id));

  r('search', async (_c, { query }) => ({
    results: await svc.search.search(query.q, { types: query.types, under: query.under, limit: query.limit, attachments: query.attachments !== '0' }),
  }));
  r('searchMisses', async (_c, { query }) => ({ misses: await svc.search.misses(query.limit) }));
  r('suggestHome', async (_c, { body }) => svc.home.suggest(body));

  r('activity', async (_c, { query }) => ({ activity: await svc.activity.list(query) }));
  r('undo', async (_c, { params }) => svc.activity.undo(params.id));

  // REMINDERS S5: the To do list
  r('listTodo', async () => svc.context.todo());

  r('listSuggestions', async (_c, { query }) => svc.suggestions.list(query.state));
  r('approveSuggestion', async (_c, { params }) => svc.suggestions.approve(params.id));
  r('dismissSuggestion', async (_c, { params }) => svc.suggestions.dismiss(params.id));
  r('setSuggestionLocations', async (_c, { params, body }) => svc.suggestions.setLocations(params.id, body.locations));

  r('getSettings', async () => svc.settings.get());
  r('putSettings', async (_c, { body }) => svc.settings.put(body));

  r('sync', async (_c, { body }) => svc.sync.apply(body));

  // P3: agent-built models (submitted through MCP), behind the session like everything else
  api.get('/assets/:file', guards.requireAuth, async (c) => {
    const m = /^([0-9a-f-]{36})\.glb$/.exec(c.req.param('file'));
    const path = m ? await svc.assets.glbPath(m[1]!) : null;
    if (!path) return c.json({ error: 'not_found' }, 404);
    try {
      const file = resolve(dataDir, path);
      if (!file.startsWith(resolve(dataDir))) return c.json({ error: 'not_found' }, 404);
      const buf = await readFile(file);
      return c.body(new Uint8Array(buf), 200, { 'content-type': 'model/gltf-binary', 'cache-control': 'private, max-age=31536000, immutable' });
    } catch {
      return c.json({ error: 'not_found' }, 404);
    }
  });
}
