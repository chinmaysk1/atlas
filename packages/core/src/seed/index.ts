// Seed. On an empty database: the locked areas, districts and landmarks at the P1 layout positions
// (production gets only these, plus Spotter's track). With `fixtures` (dev / e2e only): the P1 fixture
// notes, tasks, links and two review-queue suggestions too.
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { activityLog, landmarks, links, nodes, places, revisions, suggestions } from '../db/schema';
import { nodeOut, type Db, type NodeRow } from '../services/core';
import { LAYOUT } from './layout';

/** Stable ids so the same seed gives the same ids everywhere (handy for tests and e2e). */
export function seedId(slug: string): string {
  const h = createHash('sha1').update(`atlas-seed:${slug}`).digest();
  h[6] = (h[6]! & 0x0f) | 0x50;
  h[8] = (h[8]! & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
}

const GROW_R = 3400;
const DAY = 86_400_000;

interface SeedNode {
  slug: string;
  kind: 'area' | 'district' | 'place' | 'note' | 'task';
  title: string;
  body?: string;
  parent?: string;
  status?: 'open' | 'done';
  due?: number; // days from now
  ageDays?: number;
  slot?: string;
  by?: string;
  place?: {
    at: string; // key in LAYOUT
    scene?: string;
    scale?: number;
    growRadiusM?: number;
    labelAt?: string;
    labelY?: number;
  };
}

const AREAS: SeedNode[] = [
  { slug: 'projects', kind: 'area', title: 'Projects', body: 'Things you are building', place: { at: 'projects', growRadiusM: GROW_R, labelAt: 'tech', labelY: 90 } },
  { slug: 'academics', kind: 'area', title: 'Academics', body: 'Classes and school', place: { at: 'academics', growRadiusM: GROW_R, labelAt: 'calpoly', labelY: 100 } },
  { slug: 'personal', kind: 'area', title: 'Personal', body: 'Life outside work and school', place: { at: 'personal', growRadiusM: GROW_R, labelAt: 'downtown', labelY: 110 } },
  { slug: 'tech', kind: 'district', title: 'Tech district', parent: 'projects', place: { at: 'tech', labelY: 120 } },
  { slug: 'calpoly', kind: 'district', title: 'Cal Poly', parent: 'academics', place: { at: 'calpoly', labelY: 150 } },
  { slug: 'downtown', kind: 'district', title: 'Downtown', parent: 'personal', place: { at: 'downtown', labelY: 100 } },
  { slug: 'spotter', kind: 'place', title: 'Spotter', body: 'Sim-racing voice spotter', parent: 'tech', place: { at: 'spotter', scene: 'spotter', scale: 1.5 } },
];

const FIXTURE_PLACES: SeedNode[] = [
  { slug: 'atlas', kind: 'place', title: 'Atlas', body: 'Second brain map', parent: 'tech', place: { at: 'atlas' } },
  { slug: 'uiux', kind: 'place', title: 'UI/UX course', body: 'Cal Poly course', parent: 'calpoly', place: { at: 'uiux' } },
  { slug: 'csc365', kind: 'place', title: 'CSC 365', body: 'Databases', parent: 'calpoly', place: { at: 'csc365' } },
  { slug: 'market', kind: 'place', title: 'Farmers market', body: 'Thursday evenings', parent: 'downtown', place: { at: 'market' } },
];

const FIXTURE_ITEMS: SeedNode[] = [
  { slug: 'n1', kind: 'note', title: 'Voice callout test', parent: 'spotter', ageDays: 0.04, slot: 'sim-rig', body: 'Try left and right callouts with two cars alongside. Check that the clear call lands at the right moment.' },
  { slug: 'n2', kind: 'note', title: 'Release checklist', parent: 'spotter', ageDays: 1, slot: 'grandstand', body: 'Build, smoke test on the sim PC, then send a short note with the link.' },
  { slug: 'n3', kind: 'note', title: 'Settings redesign', parent: 'spotter', ageDays: 3, body: 'One screen, three groups: voice, timing, devices. Doubles as the UI/UX case study.' },
  { slug: 't1', kind: 'task', title: 'Blind-test the new voice clips', parent: 'spotter', due: 3, slot: 'start-line' },
  { slug: 't2', kind: 'task', title: 'Ship next build', parent: 'spotter', slot: 'pit-garage' },
  { slug: 't3', kind: 'task', title: 'Fix “car left” timing', parent: 'spotter', status: 'done', ageDays: 2 },
  { slug: 'n4', kind: 'note', title: 'Look slice', parent: 'atlas', ageDays: 0.05, body: 'The growing island, palettes, labels, the three landmarks and the Spotter scene.' },
  { slug: 't4', kind: 'task', title: 'Approve the look slice', parent: 'atlas' },
  { slug: 't5', kind: 'task', title: 'Set up the agent runner', parent: 'atlas' },
  { slug: 'n5', kind: 'note', title: 'Case study: Spotter settings', parent: 'uiux', ageDays: 4, body: 'Use the Spotter settings redesign as the course case study.' },
  { slug: 't6', kind: 'task', title: 'Quiz 4 on Tuesday', parent: 'uiux', due: 4 },
  { slug: 't7', kind: 'task', title: 'Quiz 3 review', parent: 'uiux', status: 'done', ageDays: 7 },
  { slug: 'n6', kind: 'note', title: 'Indexes cheat sheet', parent: 'csc365', ageDays: 5, body: 'B-tree for ranges, GIN for full-text, trigram for fuzzy matches.' },
  { slug: 't8', kind: 'task', title: 'Homework 6', parent: 'csc365', due: 5 },
  { slug: 'n7', kind: 'note', title: 'Stalls to visit', parent: 'market', ageDays: 8, body: 'Strawberries at the far end, the tamale stand, fresh bread.' },
  { slug: 't9', kind: 'task', title: 'Buy eggs and milk', parent: 'market' },
  { slug: 't10', kind: 'task', title: 'Return library books', parent: 'market' },
];

const LANDMARKS = [
  { asset: 'ring-campus', at: 'tech', scale: 2.1, owner: 'tech', devOwner: 'atlas' },
  { asset: 'calpoly-campus', at: 'calpoly', scale: 2.5, owner: 'calpoly', devOwner: 'calpoly' },
  { asset: 'stadium-bowl', at: 'stadium', scale: 2.1, owner: 'calpoly', devOwner: 'calpoly' },
  { asset: 'p-letter', at: 'p-letter', scale: 6, owner: 'calpoly', devOwner: 'calpoly' },
  { asset: 'market-hall', at: 'downtown', scale: 2.6, owner: 'downtown', devOwner: 'market' },
];

const LINKS = [
  { a: 'spotter', b: 'uiux', reason: 'The settings redesign is your case study.' },
  { a: 'spotter', b: 'atlas', reason: 'Both use the same voice notes.' },
  { a: 'atlas', b: 'csc365', reason: 'Same Postgres schema ideas.' },
];

export interface SeedResult {
  seeded: boolean;
  fixtures: boolean;
}

/** Marks the world as seeded (settings.world_seeded, migration 0006): the seed never runs again. */
export async function markWorldSeeded(x: Pick<Db, 'execute'>): Promise<void> {
  await x.execute(sql`INSERT INTO settings (id, world_seeded) VALUES (1, true) ON CONFLICT (id) DO UPDATE SET world_seeded = true`);
}

/**
 * Seeds a fresh database once: only while settings.world_seeded is false AND no node exists, then sets
 * the flag, so a wiped world stays blank after a restart. `again` (tests only) ignores the flag.
 */
export async function seedDatabase(db: Db, opts: { fixtures?: boolean; again?: boolean } = {}): Promise<SeedResult> {
  const fixtures = !!opts.fixtures;
  return db.transaction(async (tx): Promise<SeedResult> => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(7266002)`);
    const [{ n, done } = { n: 0, done: false }] = await tx.execute<{ n: number; done: boolean | null }>(
      sql`SELECT (SELECT count(*)::int FROM nodes) AS n, (SELECT world_seeded FROM settings WHERE id = 1) AS done`,
    );
    if (Number(n) > 0 || (done && !opts.again)) return { seeded: false, fixtures };

    const now = Date.now();
    const all = [...AREAS, ...(fixtures ? [...FIXTURE_PLACES, ...FIXTURE_ITEMS] : [])];
    const ids = new Map(all.map((s) => [s.slug, seedId(s.slug)]));
    const inserted: NodeRow[] = [];
    let i = 0;
    for (const s of all) {
      const age = s.ageDays !== undefined ? s.ageDays * DAY : 30 * DAY - i * 1000;
      const created = new Date(now - (s.kind === 'note' || s.kind === 'task' ? age + 1000 * 60 : 30 * DAY - i * 1000));
      const updated = new Date(now - (s.ageDays !== undefined ? age : 30 * DAY - i * 1000));
      i++;
      const [row] = await tx
        .insert(nodes)
        .values({
          id: ids.get(s.slug)!,
          kind: s.kind,
          title: s.title,
          bodyMd: s.body ?? '',
          status: s.kind === 'task' ? (s.status ?? 'open') : null,
          dueAt: s.due !== undefined ? new Date(now + s.due * DAY) : null,
          parentId: s.parent ? ids.get(s.parent)! : null,
          sort: i,
          slot: s.slot ?? null,
          createdBy: s.by ?? 'you',
          createdAt: created,
          updatedAt: updated,
        })
        .returning();
      inserted.push(row!);
      if (s.place) {
        const at = LAYOUT[s.place.at]!;
        const label = s.place.labelAt ? LAYOUT[s.place.labelAt]! : null;
        await tx.insert(places).values({
          nodeId: row!.id,
          x: at.x,
          z: at.z,
          lat: at.lat,
          lon: at.lon,
          address: s.slug,
          scene: s.place.scene ?? null,
          scale: s.place.scale ?? null,
          growRadiusM: s.place.growRadiusM ?? null,
          labelX: label?.x ?? null,
          labelZ: label?.z ?? null,
          labelY: s.place.labelY ?? null,
          placedBy: 'seed',
        });
      }
    }
    for (const r of inserted) {
      await tx.insert(revisions).values({ nodeId: r.id, snapshotJson: nodeOut(r), reason: 'create', actor: 'seed', at: r.createdAt });
    }
    let k = 0;
    for (const lm of LANDMARKS) {
      const at = LAYOUT[lm.at]!;
      await tx.insert(landmarks).values({
        ownerId: ids.get(fixtures ? lm.devOwner : lm.owner)!,
        asset: lm.asset,
        x: at.x,
        z: at.z,
        lat: at.lat,
        lon: at.lon,
        scale: lm.scale,
        createdAt: new Date(now - 30 * DAY + k++ * 1000),
      });
    }

    if (fixtures) {
      const at = new Date(now - 6 * DAY);
      for (const l of LINKS) {
        await tx.insert(links).values({ src: ids.get(l.a)!, dst: ids.get(l.b)!, kind: 'related', reason: l.reason, createdBy: 'seed', createdAt: at, updatedAt: at });
      }
      await tx.insert(suggestions).values([
        {
          opJson: { op: 'link', link: { src: ids.get('n3')!, dst: ids.get('n5')!, kind: 'related', reason: 'The settings redesign is your case study.' } },
          title: 'Link “Settings redesign” and “Case study: Spotter settings”',
          reason: 'The settings redesign is your case study.',
          sourceRef: 'Claude Code session',
          createdBy: 'Claude',
          createdAt: new Date(now - 2 * 3600_000),
        },
        {
          opJson: { op: 'create_node', node: { kind: 'task', title: 'Submit lab 5', parentId: ids.get('csc365')!, dueAt: new Date(now + 3 * DAY).toISOString() } },
          title: 'Add a task “Submit lab 5” to “CSC 365”',
          reason: 'Posted on Canvas this morning.',
          sourceRef: 'Canvas',
          createdBy: 'Codex',
          createdAt: new Date(now - 3 * 3600_000),
        },
      ]);
      await tx.insert(activityLog).values([
        { actor: 'Codex', action: 'create', summary: 'added 3 tasks to “CSC 365”', whereText: 'Academics › Cal Poly', at: new Date(now - 3 * 3600_000) },
        { actor: 'Claude', action: 'create', summary: 'added 2 notes to “Atlas”', whereText: 'Projects › Tech district', at: new Date(now - 3600_000) },
      ]);
    }
    await markWorldSeeded(tx);
    return { seeded: true, fixtures };
  });
}
