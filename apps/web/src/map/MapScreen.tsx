import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { world as worldData, entityName } from '../fixtures';
import { PALETTES } from '../world/palettes';
import type { Accents, PaletteId, ZoomLevel } from '../world/types';
import { World } from '../world/World';
import { Icon } from './icons';
import { SearchBar } from './SearchBar';
import { AreaPeek } from './AreaPeek';
import { PinLinks, PinPreview, PlaceCard, type CardTarget } from './PlaceCard';
import { SettingsButton, type PlaceView } from './Settings';
import { getState, useStore } from './store';
import { Sheet, type Detent, type Tab } from './Sheet';
import { TrayButton } from './Tray';
import './map.css';
import './cards.css';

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

const VIEW = 'atlas.placeView';
function loadView(): PlaceView {
  try {
    return localStorage.getItem(VIEW) === 'sheet' ? 'sheet' : 'cards';
  } catch {
    return 'cards';
  }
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
  const st = useStore();
  const places = st.places;
  const [view, setView] = useState<PlaceView>(loadView);
  const viewRef = useRef(view);
  viewRef.current = view;
  const [card, setCard] = useState<CardTarget | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [peek, setPeek] = useState<string | null>(null);
  const pointer = useRef<{ x: number; y: number } | null>(null);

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
      w.on('hover', setHover),
      w.on('select', (id) => {
        setSelected(id);
        setNoteId(null);
        setCard(null);
        if (id) setDetent('half');
      }),
      w.on('pin', ({ pinId, placeId }) => {
        const s = getState();
        if (viewRef.current === 'cards') {
          setCard({ placeId, itemId: s.pinItem[pinId] ?? null });
          return;
        }
        const pin = worldData.pins.find((p) => p.id === pinId);
        const info = s.places[placeId];
        if (!pin || !info) return;
        if (pin.type === 'note') {
          setTab('notes');
          setNoteId(info.notes.find((n) => n.id === s.pinItem[pinId])?.id ?? null);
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

  useEffect(() => {
    try {
      localStorage.setItem(VIEW, view);
    } catch {
      /* ignore */
    }
    setCard(null);
  }, [view]);
  // a card belongs to the place scene
  const prevLevel = useRef(level);
  useEffect(() => {
    if (prevLevel.current === 'place' && level !== 'place') setCard(null);
    prevLevel.current = level;
  }, [level]);

  // area/district/place hover -> snippet card (after a short pause, so panning doesn't flicker)
  useEffect(() => {
    if (phone) return;
    const ok = hover && level !== 'place' && worldData.entities.some((e) => e.id === hover);
    const t = setTimeout(() => setPeek(ok ? hover : null), ok ? 220 : 120);
    return () => clearTimeout(t);
  }, [hover, level, phone]);
  useEffect(() => {
    const move = (e: PointerEvent) => {
      if (e.pointerType !== 'touch') pointer.current = { x: e.clientX, y: e.clientY };
    };
    const down = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest?.('.peek')) setPeek(null);
    };
    addEventListener('pointermove', move);
    addEventListener('pointerdown', down);
    return () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerdown', down);
    };
  }, []);
  // phone: the first tap on a label shows its snippet card; tapping the card (or the label again) zooms in
  useEffect(() => {
    const ov = overlayRef.current;
    if (!phone || !ov) return;
    const f = (e: MouseEvent) => {
      const el = (e.target as HTMLElement).closest?.('.lbl.area, .lbl.district, .lbl.place') as HTMLElement | null;
      const id = el?.dataset.id;
      if (!id) return;
      if (peekRef.current !== id) {
        e.stopPropagation();
        setPeek(id);
      } else setPeek(null);
    };
    ov.addEventListener('click', f, true);
    return () => ov.removeEventListener('click', f, true);
  }, [phone]);
  const peekRef = useRef(peek);
  peekRef.current = peek;

  const sheetOpen = view === 'sheet' && !!selected && !!places[selected];
  const cardOpen = view === 'cards' && !!card && level === 'place' && card.placeId === selected;
  useEffect(() => {
    worldRef.current?.setInsets(sheetOpen ? (phone ? { left: 0, bottom: Math.min(sheetH, innerHeight * 0.5) } : { left: 356, bottom: 0 }) : { left: 0, bottom: 0 });
  }, [sheetOpen, phone, sheetH]);

  const closeCard = useCallback(() => setCard(null), []);
  const select = useCallback((id: string | null) => worldRef.current?.select(id), []);
  const go = useCallback((id: string) => {
    const w = worldRef.current;
    if (!w) return;
    if (getState().places[id]) w.select(id);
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
      if (e.key !== 'Escape') return;
      if (card) return setCard(null);
      if ((e.target as HTMLElement).tagName === 'INPUT') return;
      if (noteId) setNoteId(null);
      else if (back) back.act();
    };
    addEventListener('keydown', f);
    return () => removeEventListener('keydown', f);
  }, [noteId, back, card]);

  return (
    <div className={`map${pal.dark ? ' dark' : ''}${pal.lightLabels ? ' light-labels' : ''}${phone ? ' phone' : ''}${sheetOpen ? ' sheet-open' : ''}${cardOpen ? ' card-open' : ''}`} data-palette={style.palette} data-level={level} data-ready={ready ? '1' : '0'}>
      <canvas ref={canvasRef} className="map-canvas" aria-label="Map" />
      <div ref={overlayRef} className="labels" />
      <SearchBar onPick={(id, kind, placeId) => {
        if (kind === 'place') go(id);
        else {
          go(placeId);
          setTab(kind === 'note' ? 'notes' : 'tasks');
          setNoteId(kind === 'note' ? id : null);
          if (viewRef.current === 'cards') setTimeout(() => setCard({ placeId, itemId: id }), 0);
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
      {level === 'place' && <PinLinks />}
      <PinPreview enabled={view === 'cards' && level === 'place' && !phone} />
      {cardOpen && card && <PlaceCard target={card} world={worldRef.current} phone={phone} onClose={closeCard} onFocus={(itemId) => setCard((c) => (c ? { ...c, itemId } : c))} />}
      {peek && !cardOpen && <AreaPeek id={peek} phone={phone} pointer={pointer} onGo={() => (setPeek(null), go(peek))} />}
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
        placeView={view}
        setPlaceView={setView}
        username={username}
        onSignOut={onSignOut}
      />
      {!ready && !noGL && <div className="loading" aria-hidden="true" />}
      {noGL && <p className="nogl">The map needs WebGL, which this browser has turned off.</p>}
    </div>
  );
}
