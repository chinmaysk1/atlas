// P3 placement fixtures (PLAN §5, P3 brief), against the production seed (areas, districts, landmarks,
// Spotter) and the real baked island (land.bin). "Add" does what the add card does: the suggested new
// home (createNode.home) when it is the best option, else the best existing home.
import { afterAll, describe, expect, it } from 'vitest';
import { loadTerrain, visibleLand } from '../src/services/placing';
import { fresh, id, sql, type Harness } from './helpers';

afterAll(async () => {
  await sql.end();
});

const ADDS = [
  { text: 'Blind-test the new voice clips', kind: 'task' as const },
  { text: 'UI/UX quiz 4 Tuesday', kind: 'task' as const },
  { text: 'Buy eggs and milk', kind: 'task' as const },
  { text: 'Spicy miso ramen recipe', kind: 'note' as const },
  { text: 'Hike the ridge trail Saturday', kind: 'task' as const },
];

async function add(h: Harness, text: string, kind: 'note' | 'task') {
  const s = await h.svc.home.suggest({ text, kind });
  const r = s.createFirst && s.create
    ? await h.svc.nodes.create({ kind, title: text, home: { kind: s.create.kind, title: s.create.title, parentId: s.create.parentId, kit: s.create.kit, high: s.create.high } })
    : await h.svc.nodes.create({ kind, title: text, parentId: s.home!.nodeId });
  return { s, r };
}

/** Area at the top of a node's chain. */
async function areaOf(h: Harness, nodeId: string) {
  const d = await h.svc.nodes.get(nodeId, 0);
  return d.breadcrumb[0]?.title ?? d.node.title;
}

async function runAll(h: Harness) {
  const out = [];
  for (const a of ADDS) out.push(await add(h, a.text, a.kind));
  return out;
}

describe('placement fixtures', () => {
  it('puts each thought where it belongs, making new places (and land) when needed', async () => {
    const h = await fresh({ fixtures: false });
    const t = loadTerrain();
    expect(t, 'baked terrain').not.toBeNull();
    const before = (await h.svc.world.get()).places.map((p) => [p.id, p.x, p.z]);
    const [voice, quiz, eggs, ramen, hike] = await runAll(h);

    // voice -> Spotter
    expect(voice!.s.createFirst).toBeFalsy();
    expect(voice!.s.home!.nodeId).toBe(id('spotter'));
    expect(voice!.s.home!.reason).toMatch(/voice/i);
    expect(voice!.r.node.parentId).toBe(id('spotter'));

    // quiz -> Cal Poly (Academics)
    expect(quiz!.s.home!.nodeId).toBe(id('calpoly'));
    expect(quiz!.s.home!.reason).toMatch(/quiz/i);

    // eggs and milk -> a new Groceries place in Personal, with the shop front
    expect(eggs!.s.createFirst).toBe(true);
    expect(eggs!.s.create).toMatchObject({ kind: 'place', title: 'Groceries', kit: 'shop-front' });
    expect(eggs!.s.create!.breadcrumb.map((c) => c.title)).toContain('Personal');
    const groceries = await h.svc.nodes.get(eggs!.r.node.parentId!, 0);
    expect(groceries.node.title).toBe('Groceries');
    expect(groceries.place).toMatchObject({ address: 'groceries', kit: 'shop-front' });
    expect(await areaOf(h, groceries.node.id)).toBe('Personal');

    // ramen -> a new Kitchen in Personal, placeholder + an asset job
    expect(ramen!.s.create).toMatchObject({ kind: 'place', title: 'Kitchen', kit: null });
    const kitchen = await h.svc.nodes.get(ramen!.r.node.parentId!, 0);
    expect(kitchen.place).toMatchObject({ address: 'kitchen', kit: null, assetId: null });
    expect(await areaOf(h, kitchen.node.id)).toBe('Personal');
    const jobs = await h.svc.assets.listJobs('queued');
    expect(jobs.map((j) => j.nodeId)).toContain(kitchen.node.id);

    // hike -> a new Outdoors area in the hills; the island grows; trailhead sign
    expect(hike!.s.create).toMatchObject({ kind: 'area', title: 'Outdoors', kit: 'trailhead-sign', high: true });
    const outdoors = await h.svc.nodes.get(hike!.r.node.parentId!, 0);
    expect(outdoors.node.kind).toBe('area');
    expect(outdoors.place).toMatchObject({ address: 'outdoors', kit: 'trailhead-sign', growRadiusM: 2800 });
    expect(t!.land.height(outdoors.place!.x, outdoors.place!.z)).toBeGreaterThan(60); // up in the hills

    // the world: new places on dry land (with the grown state), placeholder flag, grown list; nothing else moved
    const w = await h.svc.world.get();
    expect(w.grown).toContain(outdoors.node.id);
    const vis = visibleLand(t!, w.places.filter((p) => w.grown.includes(p.id)).map((p) => ({ x: p.x, z: p.z, r: p.growRadiusM ?? 3400, p: 1 })));
    for (const pid of [groceries.node.id, kitchen.node.id, outdoors.node.id]) {
      const p = w.places.find((q) => q.id === pid)!;
      expect(vis.height(p.x, p.z), p.name).toBeGreaterThan(3);
    }
    expect(w.places.find((p) => p.id === kitchen.node.id)!.placeholder).toBe(true);
    expect(w.places.find((p) => p.id === groceries.node.id)!.placeholder).toBe(false);
    for (const [pid, x, z] of before) expect(w.places.find((p) => p.id === pid)).toMatchObject({ x, z });
    // new places keep clear of each other
    const made = w.places.filter((p) => [groceries.node.id, kitchen.node.id].includes(p.id));
    expect(Math.hypot(made[0]!.x - made[1]!.x, made[0]!.z - made[1]!.z)).toBeGreaterThan(40);
  });

  it('re-running the same adds yields the same positions and addresses', async () => {
    const spots = async () => {
      const h = await fresh({ fixtures: false });
      await runAll(h);
      const w = await h.svc.world.get();
      return w.places.filter((p) => ['groceries', 'kitchen', 'outdoors'].includes(p.address)).map((p) => `${p.address}@${p.x},${p.z}`).sort();
    };
    const a = await spots();
    const b = await spots();
    expect(a).toHaveLength(3);
    expect(b).toEqual(a);
  });
});
