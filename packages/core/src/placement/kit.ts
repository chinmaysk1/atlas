// What a new place looks like and what it is called: keyword categories -> a kit piece (packages/world
// kit v1), or none (a placeholder marker until an agent builds a custom model). Plus the footprints the
// placement needs for models already on the map. Pure data; no AI.
import { tokens } from './similarity';

export interface KitPiece {
  /** Footprint [w, d] in kit meters (manifest.json). */
  footprint: [number, number];
  /** Map scale for a new place using it, so it reads at district zoom. */
  scale: number;
}

/** Kit pieces a new place can use, and the landmarks/scenes already on the map (for footprints). */
export const KIT: Record<string, KitPiece> = {
  'shop-front': { footprint: [22, 16], scale: 4.5 },
  'trailhead-sign': { footprint: [13.4, 7.4], scale: 7 },
  library: { footprint: [31.1, 22], scale: 4.5 },
  // landmarks (scaled per landmark row)
  'ring-campus': { footprint: [254.4, 271.3], scale: 2.1 },
  'calpoly-campus': { footprint: [257.8, 178.9], scale: 2.5 },
  'stadium-bowl': { footprint: [147.7, 206.4], scale: 2.1 },
  'p-letter': { footprint: [25.3, 39.3], scale: 6 },
  'market-hall': { footprint: [132.4, 64.3], scale: 2.6 },
};

/** Place scenes: pad [w, d] in scene meters. */
export const SCENE_PADS: Record<string, [number, number]> = { spotter: [150, 100] };

/** Footprint radius (m) of a kit piece at a scale. */
export const kitRadius = (name: string, scale?: number | null) => {
  const k = KIT[name];
  return k ? (Math.max(...k.footprint) * (scale ?? k.scale)) / 2 : 40;
};

/**
 * Same base size per level (UI4 item 6): every area landmark (models owned by an area or a district,
 * seeded ones like Cal Poly and the ring campus included) shares one footprint, every place a smaller
 * one. The map grows each with its content (normal up to ~5 items, at most 2x at 50+). Radius in m.
 * The engine normalizes every model to its level's footprint from its bounds, and new asset jobs carry
 * it (`spec.footprintM`) so agents build at the right size.
 */
export const LEVEL_FOOTPRINT = { area: 260, place: 80 } as const;

/** Footprint radius (m) of a model owned by an entity of this kind. */
export const levelFootprint = (kind: 'area' | 'district' | 'place') => (kind === 'place' ? LEVEL_FOOTPRINT.place : LEVEL_FOOTPRINT.area);

/** Default footprint radius of a placeholder marker (m): a place's base footprint. */
export const MARKER_RADIUS = LEVEL_FOOTPRINT.place;

export interface Category {
  id: string;
  /** Name of the new place (or area). */
  name: string;
  /** The area it belongs in, by title (a new area of that name if none exists). */
  area: string;
  /** True: the category is its own new area (e.g. Outdoors). */
  ownArea?: boolean;
  /** True: it goes to the area's existing district (school -> Cal Poly), never a new place. */
  existing?: boolean;
  /** Kit piece, or null: placeholder marker + an asset job. */
  kit: string | null;
  /** Prefer high ground (trails, viewpoints). */
  high?: boolean;
  words: string[];
  /** Plain reason shown with the suggestion; {w} = the matched words. */
  why: string;
}

export const CATEGORIES: Category[] = [
  { id: 'groceries', name: 'Groceries', area: 'Personal', kit: 'shop-front', words: ['grocery', 'groceries', 'buy', 'eggs', 'egg', 'milk', 'bread', 'butter', 'cheese', 'fruit', 'vegetables', 'supermarket', 'store', 'shop', 'shopping'], why: 'Mentions {w}: shopping goes in a new Groceries shop' },
  { id: 'kitchen', name: 'Kitchen', area: 'Personal', kit: null, words: ['recipe', 'recipes', 'cook', 'cooking', 'kitchen', 'ramen', 'miso', 'soup', 'bake', 'baking', 'dinner', 'lunch', 'breakfast', 'meal', 'pasta', 'curry', 'spicy'], why: 'Mentions {w}: food goes in a new Kitchen' },
  { id: 'outdoors', name: 'Outdoors', area: 'Outdoors', ownArea: true, kit: 'trailhead-sign', high: true, words: ['hike', 'hiking', 'trail', 'trails', 'ridge', 'summit', 'peak', 'camp', 'camping', 'climb', 'beach', 'surf', 'kayak', 'backpacking'], why: 'Mentions {w}: a new Outdoors area in the hills' },
  { id: 'school', name: 'Cal Poly', area: 'Academics', existing: true, kit: null, words: ['quiz', 'exam', 'midterm', 'final', 'class', 'lecture', 'homework', 'course', 'lab', 'syllabus', 'study', 'professor'], why: 'Mentions {w}: classes go to {home}' },
  { id: 'library', name: 'Library', area: 'Academics', kit: 'library', words: ['library', 'read', 'reading', 'book', 'books', 'novel'], why: 'Mentions {w}: reading goes in a new Library' },
];

/** The category a text belongs to (most matching words), with the words that matched. */
export function categorize(text: string): { cat: Category; matched: string[] } | null {
  const tok = tokens(text);
  let best: { cat: Category; matched: string[] } | null = null;
  for (const cat of CATEGORIES) {
    const stems = new Map([...cat.words].map((w) => [[...tokens(w)][0] ?? w, w]));
    const matched = [...tok].filter((t) => stems.has(t));
    if (matched.length && (!best || matched.length > best.matched.length)) best = { cat, matched };
  }
  return best;
}

/** A kit piece for a place by its name (e.g. a new "Groceries" place clicked onto the map). */
export function kitFor(title: string): string | null {
  return categorize(title)?.cat.kit ?? null;
}
