import { useEffect, useRef, useState } from 'react';
import { PALETTE_ORDER, PALETTES } from '../world/palettes';
import type { Accents, PaletteId } from '../world/types';
import { Icon } from './icons';

export type PlaceView = 'cards' | 'sheet';

const PRIMARY = ['#0a84ff', '#5e5ce6', '#30b0c7', '#ff375f', '#8e8e93'];
const SECONDARY = ['#34c759', '#00c7be', '#bf5af2', '#ff2d55', '#636366'];

function Swatches({ value, list, onChange, label }: { value: string; list: string[]; onChange: (c: string) => void; label: string }) {
  const custom = !list.includes(value.toLowerCase());
  return (
    <div className="sw-row" role="radiogroup" aria-label={label}>
      {list.map((c) => (
        <button key={c} className={`sw-dot${c === value.toLowerCase() ? ' on' : ''}`} style={{ background: c }} role="radio" aria-checked={c === value.toLowerCase()} aria-label={c} onClick={() => onChange(c)} />
      ))}
      <label className={`sw-dot custom${custom ? ' on' : ''}`} style={custom ? { background: value } : undefined} title="Custom">
        <input type="color" value={value} onChange={(e) => onChange(e.target.value)} aria-label={`Custom ${label.toLowerCase()}`} />
      </label>
    </div>
  );
}

export function SettingsButton(props: {
  style: { palette: PaletteId; accents: Accents };
  setPalette: (p: PaletteId) => void;
  setAccents: (a: Accents) => void;
  placeView: PlaceView;
  setPlaceView: (v: PlaceView) => void;
  username: string;
  onSignOut: () => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const f = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', f);
    addEventListener('keydown', k);
    return () => {
      document.removeEventListener('pointerdown', f);
      removeEventListener('keydown', k);
    };
  }, [open]);
  const { palette, accents } = props.style;
  return (
    <div className={`settings${open ? ' open' : ''}`} ref={ref}>
      <div className="glass-strong panel" role="dialog" aria-label="Settings" aria-hidden={!open}>
        <div className="pp-h">Map style</div>
        <div className="pp-rows">
          {PALETTE_ORDER.map((k) => (
            <button key={k} className={`pp-row${k === palette ? ' on' : ''}`} onClick={() => props.setPalette(k)}>
              <span className="sw" style={{ background: PALETTES[k].swatch }} />
              <span className="t">{PALETTES[k].name}</span>
              <Icon.check />
            </button>
          ))}
        </div>
        <div className="pp-h">Accents</div>
        <div className="pp-acc">
          <span className="t">Primary</span>
          <Swatches label="Primary" value={accents.primary} list={PRIMARY} onChange={(primary) => props.setAccents({ ...accents, primary })} />
          <span className="t">Secondary</span>
          <Swatches label="Secondary" value={accents.secondary} list={SECONDARY} onChange={(secondary) => props.setAccents({ ...accents, secondary })} />
        </div>
        <div className="pp-h">Place view</div>
        <div className="seg two pp-seg" role="tablist" aria-label="Place view">
          <span className="thumb" style={{ transform: `translateX(${props.placeView === 'cards' ? 0 : 100}%)` }} />
          <button role="tab" aria-selected={props.placeView === 'cards'} onClick={() => props.setPlaceView('cards')}>
            In-map cards
          </button>
          <button role="tab" aria-selected={props.placeView === 'sheet'} onClick={() => props.setPlaceView('sheet')}>
            Side sheet
          </button>
        </div>
        <div className="pp-sep" />
        <div className="pp-account">
          <span className="t">Signed in as {props.username}</span>
          <button className="btn" onClick={props.onSignOut}>
            Sign out
          </button>
        </div>
      </div>
      <button className="glass sq" aria-label="Settings" title="Settings" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Icon.gear />
      </button>
    </div>
  );
}
