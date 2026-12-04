// Public API of the World engine. React talks to the engine only through these types.

export type PaletteId = 'day' | 'golden' | 'dusk' | 'night';
export type ZoomLevel = 'region' | 'district' | 'place';
export interface Accents {
  primary: string;
  secondary: string;
}

/** Map entity kinds the engine knows about. */
export type EntityKind = 'area' | 'district' | 'place';

export interface WorldEntity {
  id: string;
  kind: EntityKind;
  name: string;
  /** Parent id (district -> area, place -> district). */
  parent?: string;
  lat: number;
  lon: number;
  /** Place scene recipe id (scenes/<id>.json), if the place has a detailed scene. */
  scene?: string;
  /** Legacy (fog of war). Areas use growRadius now; kept so older data still type-checks. */
  revealRadius?: number;
  /** Areas: how far (m) the island grows around the anchor. */
  growRadius?: number;
  /** Places with a scene: uniform scale of the scene (default 1). */
  scale?: number;
  /** Label lift in meters above the ground. */
  labelY?: number;
  /** Where the label sits, if not at the anchor (e.g. on the area's landmark). */
  labelAt?: { lat: number; lon: number };
  /** Its own model: a kit piece by name... */
  model?: string;
  /** ...or a custom glb (served by the app)... */
  modelUrl?: string;
  /** ...or a placeholder marker with this caption under its name (a model is on its way). */
  placeholder?: string;
  /** Footprint radius (m) the place reserves; a custom model without a scale is fitted to it. */
  footprint?: number;
}

/** A landmark model placed at a geo anchor. Clicking it selects `owner`. */
export interface WorldLandmark {
  /** The landmark row's id (live adds and removals). */
  id?: string;
  asset: string;
  owner: string;
  lat: number;
  lon: number;
  /** Heading in radians (three.js rotY). */
  heading?: number;
  /** Uniform scale (default 1). */
  scale?: number;
}

export interface WorldLink {
  from: string;
  to: string;
  /** How many links join the two places (arc weight). */
  count?: number;
}

export interface WorldPin {
  id: string;
  placeId: string;
  /** Pin slot name in the scene recipe; falls back to an automatic spot. */
  slot?: string;
  title: string;
  type: 'task' | 'note';
  done?: boolean;
}

export interface GeoLabel {
  text: string;
  lat: number;
  lon: number;
  water?: boolean;
}

export interface WorldData {
  entities: WorldEntity[];
  landmarks: WorldLandmark[];
  geo: GeoLabel[];
  links: WorldLink[];
  pins: WorldPin[];
  /** Areas that have grown land at start (default: all areas, in order). */
  grown?: string[];
}

/** What the UI needs to show a hover card: the entity and where it sits on screen (CSS px, canvas-relative). */
export interface HoverInfo {
  id: string;
  kind: EntityKind;
  /** Screen point of the entity's label anchor. */
  x: number;
  y: number;
  /** The pointer, if the hover came from the mouse (absent for label hovers). */
  pointer?: { x: number; y: number };
}

/** A click on the map (not a drag): what is under it. The UI decides what to do with it. */
export interface TapInfo {
  /** The place, district or area under the click (null: open land or water). */
  id: string | null;
  /** Canvas CSS px. */
  x: number;
  y: number;
  /** World ground point (m), if the click met the ground or the sea. */
  ground: { x: number; z: number } | null;
  /** Something can go there (FREE-PLACEMENT: anywhere on the map, sea and slopes too; the land adapts). */
  land: boolean;
  level: ZoomLevel;
  /** Open land: the district (or area) it belongs to. */
  near: string | null;
}

export interface WorldEvents {
  hover: string | null;
  /** Like `hover`, plus screen position; re-sent while the camera moves (at most once per frame). */
  hoverInfo: HoverInfo | null;
  /** An area finished growing (after grow()). */
  grown: string;
  select: string | null;
  zoomLevel: ZoomLevel;
  pin: { pinId: string; placeId: string };
  tap: TapInfo;
  ready: void;
  /** Press-and-drag a place: live while dragging; `end` gives the drop spot (world m) and whether it is dry land. */
  placeDrag: PlaceDrag;
  /** The island style changed (the UI's label colors follow `dark`). */
  islandStyle: { dark: boolean; sky: string };
  /** focusItem(): the camera reached the place; sheets highlight the item. */
  focusItem: { placeId: string; itemId: string | null };
}

export interface PlaceDrag {
  id: string;
  phase: 'start' | 'move' | 'end' | 'cancel';
  /** The spot under the pointer is on the map (a valid drop: the land adapts to it). */
  ok: boolean;
  /** Ground point under the pointer (world m). */
  ground: { x: number; z: number } | null;
}

/** Screen space the UI covers, so the camera keeps the focus visible. */
export interface Insets {
  left: number;
  bottom: number;
}

export interface WorldStats {
  fps: number;
  calls: number;
  triangles: number;
  textures: number;
  geometries: number;
  chunks: number;
  pixelRatio: number;
}
