import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { places, world as worldData, entityName } from '../fixtures';
import { PALETTES } from '../world/palettes';
import type { Accents, PaletteId, ZoomLevel } from '../world/types';
import { World } from '../world/World';
import { Icon } from './icons';
import { SearchBar } from './SearchBar';
import { SettingsButton } from './Settings';
import { Sheet, type Detent, type Tab } from './Sheet';
import { TrayButton } from './Tray';
import './map.css';

const STORE = 'atlas.style.v1';
interface Style {
  palette: PaletteId;
  accents: Accents;
}
function loadStyle(): Style {
  const d: Style = { palette: 'day', accents: { primary: '#0a84ff', secondary: '#34c759' } };
  try {
    const s = JSON.parse(localStorage.getItem(STORE) ?? 'null') as Partial<Style> | null;
    if (s?.palette && s.palette in PALETTES) return { ...d, ...s, accents: { ...d.accents, ...s.accents } };
  } catch {
    /* storage can be unavailable */
  }
  return d;
}

const usePhone = () => {
  const q = '(max-width: 699px)';
  const [m, setM] = useState(() => matchMedia(q).matches);
  useEffect(() => {
    const mq = matchMedia(q);
    const f = () => setM(mq.matches);
    mq.addEventListener('change', f);
    return () => mq.removeEventListener('change', f);
  }, []);
  return m;
};

export function MapScreen({ username, onSignOut }: { username: string; onSignOut: () => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const compassRef = useRef<HTMLSpanElement>(null);
  const worldRef = useRef<World | null>(null);
  const [style, setStyle] = useState<Style>(loadStyle);
  const [ready, setReady] = useState(false);
  const [noGL, setNoGL] = useState(false);
  const [level, setLevel] = useState<ZoomLevel>('region');
  const [selected, setSelected] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('notes');
  const [noteId, setNoteId] = useState<string | null>(null);
  const [detent, setDetent] = useState<Detent>('half');
  const [sheetH, setSheetH] = useState(0);
  const phone = usePhone();
  const pal = PALETTES[style.palette];

  useEffect(() => {
    const canvas = canvasRef.current!, overlay = overlayRef.current!;
    let w: World;
    try {
      w = new World({ canvas, overlay });
    } catch {
      setNoGL(true); // no WebGL: keep the chrome usable
      return;
    }
    worldRef.current = w;
    const offs = [
      w.on('zoomLevel', setLevel),
      w.on('select', (id) => {
        setSelected(id);
        setNoteId(null);
        if (id) setDetent('half');
      }),
      w.on('pin', ({ pinId, placeId }) => {
        const pin = worldData.pins.find((p) => p.id === pinId);
        const info = places[placeId];
        if (!pin || !info) return;
        if (pin.type === 'note') {
          setTab('notes');
          setNoteId(info.notes.find((n) => n.title === pin.title)?.id ?? null);
        } else setTab('tasks');
        setDetent('half');
      }),
      w.on('ready', () => setReady(true)),
    ];
    const s = loadStyle();
    void w.init(worldData, s.palette, s.accents);
    w.setCompass(compassRef.current);
    if (import.meta.env.DEV) (window as unknown as { __atlas: World }).__atlas = w;
    return () => {
      offs.forEach((f) => f());
      w.dispose();
      worldRef.current = null;
    };
  }, []);

  // style -> world + storage + chrome
  useEffect(() => {
    const w = worldRef.current;
    if (w && ready) {
      w.setPalette(style.palette);
      w.setAccents(style.accents);
    }
    try {
      localStorage.setItem(STORE, JSON.stringify(style));
    } catch {
      /* ignore */
    }
    const r = document.documentElement.style;
    r.setProperty('--accent', style.accents.primary);
    r.setProperty('--accent2', style.accents.secondary);
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', pal.sky);
    document.body.style.background = pal.sky;
  }, [style, ready, pal.sky]);

  const sheetOpen = !!selected && !!places[selected];
  useEffect(() => {
    worldRef.current?.setInsets(sheetOpen ? (phone ? { left: 0, bottom: Math.min(sheetH, innerHeight * 0.5) } : { left: 356, bottom: 0 }) : { left: 0, bottom: 0 });
  }, [sheetOpen, phone, sheetH]);

  const select = useCallback((id: string | null) => worldRef.current?.select(id), []);
  const go = useCallback((id: string) => {
    const w = worldRef.current;
    if (!w) return;
    if (places[id]) w.select(id);
    else w.flyTo(id);
  }, []);

  const back = useMemo(() => {
    if (level === 'region') return null;
    if (level === 'place' && selected) {
      const parent = worldData.entities.find((e) => e.id === selected)?.parent;
      return { text: parent ? entityName(parent) : 'All areas', act: () => select(null) };
    }
    return { text: 'All areas', act: () => worldRef.current?.flyTo('region') };
  }, [level, selected, select]);

  // Escape: note -> list -> close sheet -> up a level
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || (e.target as HTMLElement).tagName === 'INPUT') return;
      if (noteId) setNoteId(null);
      else if (back) back.act();
    };
    addEventListener('keydown', f);
    return () => removeEventListener('keydown', f);
  }, [noteId, back]);

  return (
    <div className={`map${pal.dark ? ' dark' : ''}${pal.lightLabels ? ' light-labels' : ''}${phone ? ' phone' : ''}${sheetOpen ? ' sheet-open' : ''}`} data-palette={style.palette} data-level={level} data-ready={ready ? '1' : '0'}>
      <canvas ref={canvasRef} className="map-canvas" aria-label="Map" />
      <div ref={overlayRef} className="labels" />
      <SearchBar onPick={(id, kind, placeId) => {
        if (kind === 'place') go(id);
        else {
          go(placeId);
          setTab(kind === 'note' ? 'notes' : 'tasks');
          setNoteId(kind === 'note' ? id : null);
        }
      }} />
      {back && (
        <button className="glass back" onClick={back.act}>
          <Icon.back />
          <span>{back.text}</span>
        </button>
      )}
      {sheetOpen && selected && (
        <Sheet
          info={places[selected]!}
          title={entityName(selected)}
          tab={tab}
          setTab={setTab}
          noteId={noteId}
          setNoteId={setNoteId}
          onClose={() => select(null)}
          onOpen={(id) => go(id)}
          phone={phone}
          detent={detent}
          setDetent={setDetent}
          onHeight={setSheetH}
        />
      )}
      <TrayButton />
      <div className="zoom">
        <button className="glass compass" aria-label="Reset to north" title="Reset to north" onClick={() => worldRef.current?.resetNorth()}>
          <span ref={compassRef} className="needle">
            <Icon.compass />
          </span>
        </button>
        <div className="glass zpill">
          <button aria-label="Zoom in" onClick={() => worldRef.current?.zoomIn()}>
            <Icon.plus />
          </button>
          <hr />
          <button aria-label="Zoom out" onClick={() => worldRef.current?.zoomOut()}>
            <Icon.minus />
          </button>
        </div>
      </div>
      <SettingsButton
        style={style}
        setPalette={(palette) => setStyle((s) => ({ ...s, palette }))}
        setAccents={(accents) => setStyle((s) => ({ ...s, accents }))}
        username={username}
        onSignOut={onSignOut}
      />
      {!ready && !noGL && <div className="loading" aria-hidden="true" />}
      {noGL && <p className="nogl">The map needs WebGL, which this browser has turned off.</p>}
    </div>
  );
}
