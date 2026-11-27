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
  /** Fog-of-war clearing radius in meters (areas and new places). */
  revealRadius?: number;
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
}

export interface WorldEvents {
  hover: string | null;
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
