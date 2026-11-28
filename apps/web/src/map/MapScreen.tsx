import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SearchResult } from '@atlas/core/api';
import { enginePin, toEngineData } from '../data/frame';
import { PALETTES } from '../world/palettes';
import type { Accents, PaletteId, ZoomLevel } from '../world/types';
import { World } from '../world/World';
import { Icon } from './icons';
import { SearchBar, type Added } from './SearchBar';
import { AreaPeek } from './AreaPeek';
import { PinLinks, PinPreview, PlaceCard, type CardTarget } from './PlaceCard';
import { SettingsButton, type PlaceView } from './Settings';
import { ensureLoaded, getState, isPlaceKind, placeInfo, placeName, toast, updateSettings, useStore } from './store';
import { Sheet, type Detent, type Tab } from './Sheet';
import { Toasts } from './Toasts';
import { TrayButton } from './Tray';
import './map.css';
import './cards.css';
import './p2.css';
import './tokens.css';

interface Style {
  palette: PaletteId;
  accents: Accents;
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
  const [ready, setReady] = useState(false);
  const [noGL, setNoGL] = useState(false);
  const [level, setLevel] = useState<ZoomLevel>('region');
  const [selected, setSelected] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('notes');
  const [noteId, setNoteId] = useState<string | null>(null);
  const [detent, setDetent] = useState<Detent>('half');
  const [sheetH, setSheetH] = useState(0);
  const phone = usePhone();
  const st = useStore();
  // the look and the place view are saved on the server (and cached for offline starts)
  const style: Style = useMemo(
    () => ({ palette: st.settings?.palette ?? 'day', accents: { primary: st.settings?.primary ?? '#0a84ff', secondary: st.settings?.secondary ?? '#34c759' } }),
    [st.settings?.palette, st.settings?.primary, st.settings?.secondary],
  );
  const view: PlaceView = st.settings?.placeView ?? 'cards';
  const setView = useCallback((v: PlaceView) => updateSettings({ placeView: v }), []);
  const pal = PALETTES[style.palette];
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
        if (id) {
          setDetent('half');
          void ensureLoaded(id);
        }
      }),
      w.on('pin', ({ pinId, placeId }) => {
        void ensureLoaded(placeId);
        if (viewRef.current === 'cards') {
          setCard({ placeId, itemId: pinId });
          return;
        }
        const pin = getState().pins[pinId];
        if (!pin) return;
        if (pin.type === 'note') {
          setTab('notes');
          setNoteId(pinId);
        } else setTab('tasks');
        setDetent('half');
      }),
      w.on('ready', () => setReady(true)),
    ];
    const s0 = getState();
    const data = toEngineData({ places: Object.values(s0.places), landmarks: s0.boot?.landmarks ?? [], pins: Object.values(s0.pins), links: s0.worldLinks, grown: s0.boot?.grown ?? [] });
    void w.init(data, style.palette, style.accents);
    w.setCompass(compassRef.current);
    if (import.meta.env.DEV) (window as unknown as { __atlas: World }).__atlas = w;
    return () => {
      offs.forEach((f) => f());
      w.dispose();
      worldRef.current = null;
    };
    // the engine starts once, from the snapshot; later changes reach it through the effects below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // live data -> engine: pins, links, names
  useEffect(() => {
    if (ready) worldRef.current?.setPins(Object.values(st.pins).map(enginePin));
  }, [st.pins, ready]);
  useEffect(() => {
    if (ready) worldRef.current?.setLinks(st.worldLinks.map((l) => ({ from: l.from, to: l.to })));
  }, [st.worldLinks, ready]);
  useEffect(() => {
    if (ready) worldRef.current?.setNames(Object.fromEntries(Object.values(st.places).map((p) => [p.id, p.name])));
  }, [st.places, ready]);
  // a place was added or removed elsewhere: the running map can't grow it, so offer a reload
  useEffect(() => {
    if (st.stale) toast('The map changed.', { action: { label: 'Reload', run: () => location.reload() }, ms: 60_000 });
  }, [st.stale]);

  // style -> world + chrome
  useEffect(() => {
    const w = worldRef.current;
    if (w && ready) {
      w.setPalette(style.palette);
      w.setAccents(style.accents);
    }
    const r = document.documentElement.style;
    r.setProperty('--accent', style.accents.primary);
    r.setProperty('--accent2', style.accents.secondary);
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', pal.sky);
    document.body.style.background = pal.sky;
  }, [style, ready, pal.sky]);

  useEffect(() => {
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
    const ok = hover && level !== 'place' && !!getState().places[hover];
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

  const sheetInfo = selected ? placeInfo(st, selected) : null;
  const sheetOpen = view === 'sheet' && !!sheetInfo;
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

  const highlight = useCallback((id: string | null) => worldRef.current?.highlight(id), []);
  /** Opens a search result or a freshly added thought: fly to its place, then show its card. */
  const openResult = useCallback(
    (r: Pick<SearchResult, 'id' | 'kind' | 'placeId'>) => {
      if (isPlaceKind(r.kind)) return go(r.id);
      if (!r.placeId) return;
      void ensureLoaded(r.placeId);
      go(r.placeId);
      setTab(r.kind === 'task' ? 'tasks' : 'notes');
      setNoteId(r.kind === 'task' ? null : r.id);
      if (viewRef.current === 'cards') setTimeout(() => setCard({ placeId: r.placeId!, itemId: r.id }), 0);
    },
    [go],
  );

  const back = useMemo(() => {
    if (level === 'region') return null;
    if (level === 'place' && selected) {
      const parent = st.places[selected]?.parentId;
      return { text: parent ? placeName(parent) : 'All areas', act: () => select(null) };
    }
    return { text: 'All areas', act: () => worldRef.current?.flyTo('region') };
  }, [level, selected, select, st.places]);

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
      <SearchBar onPick={openResult} onAdded={(a: Added) => openResult({ id: a.nodeId, kind: 'note', placeId: a.placeId })} onHighlight={highlight} />
      {back && (
        <button className="glass back" onClick={back.act}>
          <Icon.back />
          <span>{back.text}</span>
        </button>
      )}
      {sheetOpen && selected && sheetInfo && (
        <Sheet
          info={sheetInfo}
          title={placeName(selected)}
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
      <TrayButton onHighlight={highlight} />
      <Toasts />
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
        setPalette={(palette) => updateSettings({ palette })}
        setAccents={(accents) => updateSettings({ primary: accents.primary, secondary: accents.secondary })}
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
