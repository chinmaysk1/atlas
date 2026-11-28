// Static fake data for the P1 look slice. Replaced by the real API in P2.
import type { GeoLabel, WorldData, WorldEntity } from '../world/types';
import { GROW_R, SCALES } from './items';
import layout from './layout.json';

export interface Note {
  id: string;
  title: string;
  body: string;
  updated: string;
}
export interface Task {
  id: string;
  title: string;
  done: boolean;
  due?: string;
}
export interface Connection {
  to: string;
  label: string;
  why: string;
}
export interface PlaceInfo {
  id: string;
  subtitle: string;
  notes: Note[];
  tasks: Task[];
  connected: Connection[];
}

// Spots come from the similarity layout (packages/world/terrain/layout.ts -> layout.json).
const GEO: GeoLabel[] = [];

const L = layout as Record<string, { lat: number; lon: number }>;
const at = (id: string) => ({ lat: L[id]!.lat, lon: L[id]!.lon });

/** Areas in the order they were added: the island starts around the first and grows with each. */
const entities: WorldEntity[] = [
  // areas (anchor = center of the grown land; label on the main landmark)
  { id: 'projects', kind: 'area', name: 'Projects', ...at('projects'), growRadius: GROW_R, labelAt: at('tech'), labelY: 90 },
  { id: 'academics', kind: 'area', name: 'Academics', ...at('academics'), growRadius: GROW_R, labelAt: at('calpoly'), labelY: 100 },
  { id: 'personal', kind: 'area', name: 'Personal', ...at('personal'), growRadius: GROW_R, labelAt: at('downtown'), labelY: 110 },
  // districts (labels float above their landmark)
  { id: 'tech', kind: 'district', name: 'Tech district', parent: 'projects', ...at('tech'), labelY: 120 },
  { id: 'calpoly', kind: 'district', name: 'Cal Poly', parent: 'academics', ...at('calpoly'), labelY: 150 },
  { id: 'downtown', kind: 'district', name: 'Downtown', parent: 'personal', ...at('downtown'), labelY: 100 },
  // places
  { id: 'spotter', kind: 'place', name: 'Spotter', parent: 'tech', ...at('spotter'), scene: 'spotter', scale: SCALES.scene },
  { id: 'atlas', kind: 'place', name: 'Atlas', parent: 'tech', ...at('atlas') },
  { id: 'uiux', kind: 'place', name: 'UI/UX course', parent: 'calpoly', ...at('uiux') },
  { id: 'csc365', kind: 'place', name: 'CSC 365', parent: 'calpoly', ...at('csc365') },
  { id: 'market', kind: 'place', name: 'Farmers market', parent: 'downtown', ...at('market') },
];

export const world: WorldData = {
  entities,
  landmarks: [
    { asset: 'ring-campus', owner: 'atlas', ...at('tech'), scale: SCALES['ring-campus'] },
    { asset: 'calpoly-campus', owner: 'calpoly', ...at('calpoly'), scale: SCALES['calpoly-campus'] },
    { asset: 'stadium-bowl', owner: 'calpoly', ...at('stadium'), scale: SCALES['stadium-bowl'] },
    { asset: 'p-letter', owner: 'calpoly', ...at('p-letter'), scale: SCALES['p-letter'] },
    { asset: 'market-hall', owner: 'market', ...at('downtown'), scale: SCALES['market-hall'] },
  ],
  // invented, plain geography names (never the real island's)
  geo: GEO,
  links: [
    { from: 'spotter', to: 'uiux' },
    { from: 'spotter', to: 'atlas' },
    { from: 'atlas', to: 'csc365' },
  ],
  pins: [
    { id: 'p1', placeId: 'spotter', slot: 'pit-garage', title: 'Ship next build', type: 'task' },
    { id: 'p2', placeId: 'spotter', slot: 'start-line', title: 'Blind-test the new voice clips', type: 'task' },
    { id: 'p3', placeId: 'spotter', slot: 'sim-rig', title: 'Voice callout test', type: 'note' },
    { id: 'p4', placeId: 'spotter', slot: 'grandstand', title: 'Release checklist', type: 'note' },
    { id: 'p5', placeId: 'atlas', title: 'Approve the look slice', type: 'task' },
    { id: 'p6', placeId: 'uiux', title: 'Quiz 4 on Tuesday', type: 'task' },
    { id: 'p7', placeId: 'market', title: 'Buy eggs and milk', type: 'task' },
    { id: 'p8', placeId: 'csc365', title: 'Homework 6', type: 'task' },
  ],
};

export const places: Record<string, PlaceInfo> = {
  spotter: {
    id: 'spotter',
    subtitle: 'Sim-racing voice spotter',
    notes: [
      { id: 'n1', title: 'Voice callout test', updated: 'Today', body: 'Try left and right callouts with two cars alongside. Check that the clear call lands at the right moment.' },
      { id: 'n2', title: 'Release checklist', updated: 'Yesterday', body: 'Build, smoke test on the sim PC, then send a short note with the link.' },
      { id: 'n3', title: 'Settings redesign', updated: 'Mon', body: 'One screen, three groups: voice, timing, devices. Doubles as the UI/UX case study.' },
    ],
    tasks: [
      { id: 't1', title: 'Blind-test the new voice clips', done: false, due: 'Fri' },
      { id: 't2', title: 'Ship next build', done: false },
      { id: 't3', title: 'Fix “car left” timing', done: true },
    ],
    connected: [
      { to: 'uiux', label: 'UI/UX course', why: 'The settings redesign is your case study.' },
      { to: 'atlas', label: 'Atlas', why: 'Both use the same voice notes.' },
    ],
  },
  atlas: {
    id: 'atlas',
    subtitle: 'Second brain map',
    notes: [{ id: 'n4', title: 'Look slice', updated: 'Today', body: 'The growing island, palettes, labels, the three landmarks and the Spotter scene.' }],
    tasks: [
      { id: 't4', title: 'Approve the look slice', done: false },
      { id: 't5', title: 'Set up the agent runner', done: false },
    ],
    connected: [
      { to: 'spotter', label: 'Spotter', why: 'Both use the same voice notes.' },
      { to: 'csc365', label: 'CSC 365', why: 'Same Postgres schema ideas.' },
    ],
  },
  uiux: {
    id: 'uiux',
    subtitle: 'Cal Poly course',
    notes: [{ id: 'n5', title: 'Case study: Spotter settings', updated: 'Tue', body: 'Use the Spotter settings redesign as the course case study.' }],
    tasks: [
      { id: 't6', title: 'Quiz 4 on Tuesday', done: false, due: 'Tue' },
      { id: 't7', title: 'Quiz 3 review', done: true },
    ],
    connected: [{ to: 'spotter', label: 'Spotter', why: 'The settings redesign is your case study.' }],
  },
  csc365: {
    id: 'csc365',
    subtitle: 'Databases',
    notes: [{ id: 'n6', title: 'Indexes cheat sheet', updated: 'Wed', body: 'B-tree for ranges, GIN for full-text, trigram for fuzzy matches.' }],
    tasks: [{ id: 't8', title: 'Homework 6', done: false, due: 'Thu' }],
    connected: [{ to: 'atlas', label: 'Atlas', why: 'Same Postgres schema ideas.' }],
  },
  market: {
    id: 'market',
    subtitle: 'Thursday evenings',
    notes: [{ id: 'n7', title: 'Stalls to visit', updated: 'Last week', body: 'Strawberries at the far end, the tamale stand, fresh bread.' }],
    tasks: [
      { id: 't9', title: 'Buy eggs and milk', done: false },
      { id: 't10', title: 'Return library books', done: false },
    ],
    connected: [],
  },
};

export const breadcrumb = (id: string): string => {
  const e = entities.find((x) => x.id === id);
  if (!e?.parent) return '';
  const p = entities.find((x) => x.id === e.parent);
  const up = p ? breadcrumb(p.id) : '';
  return [up, p?.name].filter(Boolean).join(' › ');
};

export const entityName = (id: string) => entities.find((e) => e.id === id)?.name ?? id;

export interface SearchItem {
  kind: 'place' | 'note' | 'task';
  id: string;
  placeId: string;
  title: string;
  crumb: string;
}

export const searchIndex: SearchItem[] = [
  ...entities.map((e) => ({ kind: 'place' as const, id: e.id, placeId: e.id, title: e.name, crumb: breadcrumb(e.id) || 'Area' })),
  ...Object.values(places).flatMap((p) => [
    ...p.notes.map((n) => ({ kind: 'note' as const, id: n.id, placeId: p.id, title: n.title, crumb: `${breadcrumb(p.id)} › ${entityName(p.id)}` })),
    ...p.tasks.map((t) => ({ kind: 'task' as const, id: t.id, placeId: p.id, title: t.title, crumb: `${breadcrumb(p.id)} › ${entityName(p.id)}` })),
  ]),
];

export const suggestions = [
  { who: 'Claude', when: '2h ago', title: 'Link Spotter ↔ UI/UX course', why: 'The settings redesign is your case study.' },
  { who: 'Codex', when: 'from Canvas', title: 'New task at Cal Poly: Quiz 4 on Tuesday', why: 'Posted on Canvas this morning.' },
];
export const activity = [
  { who: 'You', when: 'Just now', text: 'opened Spotter' },
  { who: 'Claude', when: '1h ago', text: 'added 2 notes to Atlas' },
  { who: 'Codex', when: '3h ago', text: 'added 3 tasks to Cal Poly' },
];
