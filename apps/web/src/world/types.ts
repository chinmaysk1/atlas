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
}

/** A landmark model placed at a geo anchor. Clicking it selects `owner`. */
export interface WorldLandmark {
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

export interface WorldEvents {
  hover: string | null;
  /** Like `hover`, plus screen position; re-sent while the camera moves (at most once per frame). */
  hoverInfo: HoverInfo | null;
  /** An area finished growing (after grow()). */
  grown: string;
  select: string | null;
  zoomLevel: ZoomLevel;
  pin: { pinId: string; placeId: string };
  ready: void;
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
