// UI6: pure helpers for the note sheet (placement beside its district sheet, due-date fields). No DOM.
export type Side = 'right' | 'left' | 'below' | 'above';
export const SIDES: Side[] = ['right', 'left', 'below', 'above'];
export type Rect = [number, number, number, number];

/** "2026-11-28" (local) for a date input, from an ISO time. */
export function dateValue(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
/** A date input's value -> ISO at local noon (so the day never shifts across time zones). */
export function dateToIso(v: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  return new Date(`${v}T12:00:00`).toISOString();
}


export interface Cand {
  ax: number;
  ay: number;
  r: number;
  w: number;
  h: number;
}
/**
 * Where a place's sheet and its open note sheet go together: the pair as one box, the note on the
 * sheet's free side (right preferred, left if no room). Phone: the note takes the sheet's spot.
 */
export function placeWithNote(
  c: Cand,
  nz: { w: number; h: number },
  phone: boolean,
  S: { l: number; t: number; r: number; b: number },
  rings: { x: number; y: number; r: number }[],
  cover: (r: number[], q: { x: number; y: number; r: number }) => boolean,
  prev: Side | undefined,
  hud: Rect[],
): { side: Side; box: Rect; sheet: { x: number; y: number }; note: { x: number; y: number }; join: 'r' | 'l' } {
  const W = phone ? nz.w : c.w + nz.w, H = phone ? nz.h : Math.max(c.h, nz.h);
  const order = prev ? [prev, ...SIDES.filter((x) => x !== prev)] : SIDES;
  // phone: never under the HUD buttons (pass 3); a note that fits nowhere else is clamped above them below
  for (const pass of phone ? [0, 1, 2] : [0, 1, 2, 3]) {
    const off = pass === 0 ? c.r * 0.85 + 14 : 14;
    for (const side of order) {
      let x = side === 'right' ? c.ax + off : side === 'left' ? c.ax - off - W : c.ax - (phone ? W / 2 : c.w / 2);
      let y = side === 'below' ? c.ay + off : side === 'above' ? c.ay - off - H : c.ay - 18;
      if (side === 'right' || side === 'left') y = Math.min(Math.max(y, S.t), S.b - H);
      else x = Math.min(Math.max(x, S.l), S.r - W);
      if (x < S.l || x + W > S.r || y < S.t || y + H > S.b) continue;
      const box: Rect = [x - 6, y - 6, x + W + 6, y + H + 6];
      // pass 0: clear of every model; pass 1: clear of the dots; pass 2: anywhere clear of the HUD; pass 3 (desktop): anywhere
      if (pass < 3 && hud.some((q) => box[0] < q[2] && box[2] > q[0] && box[1] < q[3] && box[3] > q[1])) continue;
      if (pass < 2 && rings.some((q) => (pass === 0 ? cover(box, q) : cover(box, { ...q, r: 6 })))) continue;
      if (phone) return { side, box, sheet: { x, y }, note: { x, y }, join: 'r' };
      // the note on the side away from the place: left of the pair when the pair is left of it
      return side === 'left'
        ? { side, box, sheet: { x: x + nz.w, y }, note: { x, y }, join: 'l' }
        : { side, box, sheet: { x, y }, note: { x: x + c.w, y }, join: 'r' };
    }
  }
  // no side has room (a tall note on a phone): keep it on screen anyway, clamped into the safe box and above the HUD buttons
  const bottom = Math.min(S.b, ...hud.filter((q) => q[2] > S.l && q[0] < S.r).map((q) => q[1]));
  const x = Math.min(Math.max(c.ax - (phone ? W / 2 : c.w / 2), S.l), Math.max(S.l, S.r - W));
  const y = Math.min(Math.max(c.ay + 14, S.t), Math.max(S.t, bottom - H));
  const box: Rect = [x - 6, y - 6, x + W + 6, y + H + 6];
  if (phone) return { side: 'below', box, sheet: { x, y }, note: { x, y }, join: 'r' };
  return { side: 'below', box, sheet: { x, y }, note: { x: x + c.w, y }, join: 'r' };
}

