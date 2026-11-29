// The map frame: world x/z (meters) <-> the lat/lon the World engine still uses internally.
// Constants come from the terrain bake (public/world/terrain/index.json: origin, mPerDegLat/Lon).
import type { WorldData as ApiWorld, WorldPin as ApiPin, WorldPlace as ApiPlace } from '@atlas/core/api';
import type { WorldData, WorldEntity, WorldLandmark, WorldPin } from '../world/types';

const LAT0 = 21.475;
const LON0 = -157.965;
const M_LAT = 36907.75230416027;
const M_LON = 34545.9684069839;

export const toLatLon = (x: number, z: number) => ({ lat: LAT0 - z / M_LAT, lon: LON0 + x / M_LON });

export function enginePin(p: ApiPin): WorldPin {
  return { id: p.id, placeId: p.placeId, slot: p.slot ?? undefined, title: p.title, type: p.type, done: p.done };
}

export const PLACEHOLDER_CAPTION = 'Model coming on the next agent run';

/** One API place as an engine entity. */
export function engineEntity(p: ApiPlace): WorldEntity {
  const e: WorldEntity = {
    id: p.id,
    kind: p.kind,
    name: p.name,
    parent: p.parentId ?? undefined,
    ...toLatLon(p.x, p.z),
  };
  if (p.scene) e.scene = p.scene;
  if (p.scale != null) e.scale = p.scale;
  if (p.growRadiusM != null) e.growRadius = p.growRadiusM;
  if (p.labelY != null) e.labelY = p.labelY;
  if (p.labelX != null && p.labelZ != null) e.labelAt = toLatLon(p.labelX, p.labelZ);
  if (p.footprintM != null) e.footprint = p.footprintM;
  if (p.assetUrl) e.modelUrl = p.assetUrl;
  else if (p.kit) e.model = p.kit;
  else if (p.placeholder) e.placeholder = PLACEHOLDER_CAPTION;
  return e;
}

/** One API landmark row as an engine landmark. */
export function engineLandmark(l: ApiWorld['landmarks'][number]): WorldLandmark {
  return { id: l.id, asset: l.asset, owner: l.ownerId, ...toLatLon(l.x, l.z), heading: l.heading ?? undefined, scale: l.scale ?? undefined };
}

/** The API snapshot as the engine wants it (it starts from lat/lon). */
export function toEngineData(w: Pick<ApiWorld, 'places' | 'landmarks' | 'pins' | 'links' | 'grown'>): WorldData {
  const entities: WorldEntity[] = w.places.map(engineEntity);
  return {
    entities,
    landmarks: w.landmarks.map(engineLandmark),
    geo: [],
    links: w.links.map((l) => ({ from: l.from, to: l.to, count: l.count })),
    pins: w.pins.map(enginePin),
    grown: w.grown,
  };
}
