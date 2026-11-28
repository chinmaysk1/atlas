// What the similarity layout needs to know about the fixture areas, districts, places and landmarks,
// in the order they were "added". `packages/world/terrain/layout.ts` places them on the island and
// writes layout.json; index.ts reads the spots from there. Pure data (no imports from the app).
import type { PlaceItem } from '@atlas/core/placement';

/** Landmark and scene scales: exaggerated like Apple Maps so they read at region and district zoom. */
export const SCALES = {
  'ring-campus': 2.1,
  'calpoly-campus': 2.5,
  'stadium-bowl': 2.1,
  'p-letter': 6,
  'market-hall': 2.6,
  /** Place scenes (the Spotter kart track). */
  scene: 1.5,
} as const;

/** Footprint radius from a landmark's footprint [w, d] and scale. */
const R = (w: number, d: number, s: number) => Math.round((Math.max(w, d) * s) / 2);

const AREA_R = 1100;

/** Words each area holds (its places' titles and notes), for similarity between areas. */
const WORDS = {
  projects: ['Spotter', 'voice spotter', 'sim racing', 'release', 'build', 'settings redesign', 'UI/UX case study', 'Atlas', 'second brain map', 'Postgres schema'],
  academics: ['UI/UX course', 'quiz', 'case study', 'Spotter settings', 'CSC 365', 'databases', 'Postgres indexes', 'homework'],
  personal: ['farmers market', 'groceries', 'eggs', 'milk', 'library books', 'bread', 'strawberries'],
};

export const ITEMS: PlaceItem[] = [
  { id: 'projects', kind: 'area', title: 'Projects', words: WORDS.projects, links: ['academics', 'academics'], radius: AREA_R },
  { id: 'tech', kind: 'district', title: 'Tech district', parent: 'projects', radius: R(254.4, 271.3, SCALES['ring-campus']) },
  { id: 'spotter', kind: 'place', title: 'Spotter', words: ['voice', 'sim racing', 'kart'], links: ['uiux', 'atlas'], parent: 'tech', radius: R(150, 100, SCALES.scene) },

  { id: 'academics', kind: 'area', title: 'Academics', words: WORDS.academics, links: ['projects', 'projects'], radius: AREA_R },
  { id: 'calpoly', kind: 'district', title: 'Cal Poly', parent: 'academics', radius: R(257.8, 178.9, SCALES['calpoly-campus']) },
  { id: 'stadium', kind: 'landmark', title: 'Stadium', parent: 'calpoly', radius: R(147.7, 206.4, SCALES['stadium-bowl']) },
  { id: 'p-letter', kind: 'landmark', title: 'The P', parent: 'calpoly', radius: R(25.3, 39.3, SCALES['p-letter']), terrain: 'hillside' },
  { id: 'uiux', kind: 'place', title: 'UI/UX course', words: ['case study', 'Spotter settings'], links: ['spotter'], parent: 'calpoly', radius: 40, inside: true },
  { id: 'csc365', kind: 'place', title: 'CSC 365', words: ['databases', 'Postgres'], links: ['atlas'], parent: 'calpoly', radius: 40, inside: true },

  { id: 'personal', kind: 'area', title: 'Personal', words: WORDS.personal, radius: AREA_R },
  { id: 'downtown', kind: 'district', title: 'Downtown', parent: 'personal', radius: R(132.4, 64.3, SCALES['market-hall']) },
];

/** Places that are the same spot as their district (the district's main landmark). */
export const SAME_AS: Record<string, string> = { atlas: 'tech', market: 'downtown' };

/** Growth radius of an area (m): how far its land reaches. */
export const GROW_R = 3400;
