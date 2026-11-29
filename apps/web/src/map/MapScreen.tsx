import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SearchResult } from '@atlas/core/api';
import type { WorldPlace } from '@atlas/core/api';
import { engineEntity, enginePin, toEngineData, toLatLon } from '../data/frame';
import type { Accents, PaletteId, TapInfo, ZoomLevel } from '../world/types';
import { World } from '../world/World';
import { Icon } from './icons';
import { SearchBar, type Added } from './SearchBar';
import { AreaPeek } from './AreaPeek';
import { PinLinks, PinPreview } from './scene';
import { SettingsButton, type PlaceView } from './Settings';
import { ensureLoaded, getState, isPlaceKind, movePlace, placeInfo, placeName, redo, toast, undo, updateSettings, useStore } from './store';
import { historyKey, isTyping } from './history';
import { Sheets } from './Sheets';
import { QuickAdd, type Quick } from './QuickAdd';
import { Sheet, type Detent, type Tab } from './Sheet';
import { Toasts } from './Toasts';
import { TrayButton } from './Tray';
import { CloseX } from './ui4/CloseX';
import { Ui4Overlays } from './ui4/Overlays';
import { applyIsland, useLook } from './ui4/look';
import { focusItem } from './ui4/focus';
import { Picker } from './ui6/Picker';
import { UndoBar } from './ui6/UndoBar';
import { placeMenuAt, setPlaceActions } from './ui6/actions';
import { openMenu } from './ui4/overlay';
import { useLast, usePresence } from './ui4/presence';
import { installZoomGestures } from './drag/gestures';
import './map.css';
import './cards.css';
import './p2.css';
import './tokens.css';
import './p3.css';
import './ui4-world.css';
import './ui4-panels.css';
import './ui5.css';
import './ui6.css';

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
  const rootRef = useRef<HTMLDivElement>(null);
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
  // UI4 #10: site theme and island style are separate (ui4/look.ts)
  const look = useLook(st.settings);
  const viewRef = useRef(view);
  viewRef.current = view;
  // UI6: the note open in the note sheet (beside its place's in-map sheet); the place card is gone
  const [note, setNote] = useState<{ placeId: string; itemId: string; att?: { id: string; page: number | null } | null } | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [peek, setPeek] = useState<string | null>(null);
  // the label's ⋯ menu replaces its snippet card (on phone both came from the same tap and overlapped)
  const [peekMenu, setPeekMenu] = useState(false);
  useEffect(() => setPeekMenu(false), [peek]);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const [quick, setQuick] = useState<Quick | null>(null);
  const [moving, setMoving] = useState<string | null>(null);
  // press-and-drag a place (its model, label or sheet name): live while the button is held
  const [dragging, setDragging] = useState<{ id: string; ok: boolean } | null>(null);
  const movingRef = useRef(moving);
  movingRef.current = moving;
  const tapRef = useRef<(t: TapInfo) => void>(() => {});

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
        if (id) {
          setDetent('half');
          void ensureLoaded(id);
        }
      }),
      w.on('pin', ({ pinId, placeId }) => {
        void ensureLoaded(placeId);
        if (viewRef.current === 'cards') {
          setQuick(null);
          setNote({ placeId, itemId: pinId });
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
      w.on('tap', (t) => tapRef.current(t)),
      w.on('placeDrag', (d) => {
        if (d.phase === 'start' || d.phase === 'move') {
          setQuick(null);
          setDragging((cur) => (cur && cur.id === d.id && cur.ok === d.ok ? cur : { id: d.id, ok: d.ok }));
          return;
        }
        setDragging(null);
        if (d.phase !== 'end') return;
        if (!d.ok || !d.ground) return toast('Pick a spot on land.');
        const id = d.id;
        void movePlace(id, d.ground.x, d.ground.z).then((err) => {
          if (!err) return;
          toast(err, { tone: 'error' });
          // back to where the server has it
          const p = getState().places[id];
          if (p) {
            const ll = toLatLon(p.x, p.z);
            worldRef.current?.moveEntity(id, ll.lat, ll.lon);
          }
        });
      }),
    ];
    const dbl = () => setQuick(null);
    canvas.addEventListener('dblclick', dbl);
    offs.push(() => canvas.removeEventListener('dblclick', dbl));
    const s0 = getState();
    const data = toEngineData({ places: Object.values(s0.places), landmarks: s0.boot?.landmarks ?? [], pins: Object.values(s0.pins), links: s0.worldLinks, grown: s0.boot?.grown ?? [] });
    void w.init(data, look.style, style.accents);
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

  // every zoom gesture anywhere in the app goes to the map (never the browser's page zoom)
  useEffect(() => installZoomGestures(rootRef.current!, () => worldRef.current), []);
  // press-and-drag a sheet's name moves its place (the sheet carries the place's name)
  useEffect(() => {
    const root = rootRef.current!;
    const down = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      const head = t.closest?.<HTMLElement>('.msheet .sh-head');
      if (!head || t.closest('button, input')) return;
      const id = head.closest<HTMLElement>('.msheet')?.dataset.place;
      if (id) worldRef.current?.pressPlaceFromUI(id, e);
    };
    root.addEventListener('pointerdown', down);
    return () => root.removeEventListener('pointerdown', down);
  }, []);
  // hovering a place's in-map sheet lights up its arcs, like hovering the place itself
  useEffect(() => {
    const root = rootRef.current!;
    let cur: string | null = null;
    const over = (e: PointerEvent) => {
      const id = (e.target as HTMLElement).closest?.<HTMLElement>('.msheet[data-place]')?.dataset.place ?? null;
      if (id === cur) return;
      cur = id;
      worldRef.current?.setArcHover(id);
    };
    root.addEventListener('pointerover', over);
    return () => root.removeEventListener('pointerover', over);
  }, []);

  // live data -> engine: pins, links, names
  useEffect(() => {
    if (ready) worldRef.current?.setPins(Object.values(st.pins).map(enginePin));
  }, [st.pins, ready]);
  useEffect(() => {
    if (ready) worldRef.current?.setLinks(st.worldLinks.map((l) => ({ from: l.from, to: l.to, count: l.count })));
  }, [st.worldLinks, ready]);
  useEffect(() => {
    if (ready) worldRef.current?.setNames(Object.fromEntries(Object.values(st.places).map((p) => [p.id, p.name])));
  }, [st.places, ready]);
  // live places: added, removed, moved or re-modelled anywhere (this browser, another one, an agent)
  const known = useRef<Map<string, WorldPlace> | null>(null);
  useEffect(() => {
    const w = worldRef.current;
    if (!w || !ready) return;
    if (!known.current) known.current = new Map(Object.values(st.places).map((p) => [p.id, p]));
    const prev = known.current;
    const onMap = new Set(w.entityIds);
    // parents first, so a new district finds its area
    const order = Object.values(st.places).sort((a, b) => (a.kind === 'area' ? 0 : a.kind === 'district' ? 1 : 2) - (b.kind === 'area' ? 0 : b.kind === 'district' ? 1 : 2));
    for (const p of order) {
      const was = prev.get(p.id);
      if (!onMap.has(p.id)) void w.addEntity(engineEntity(p));
      else if (was && (was.x !== p.x || was.z !== p.z)) {
        const ll = toLatLon(p.x, p.z);
        w.moveEntity(p.id, ll.lat, ll.lon);
      }
      if (onMap.has(p.id) && was && (was.kit !== p.kit || was.assetUrl !== p.assetUrl || was.placeholder !== p.placeholder)) {
        const e = engineEntity(p);
        void w.setModel(p.id, { model: e.model, modelUrl: e.modelUrl, placeholder: e.placeholder, scale: e.scale });
      }
    }
    for (const id of onMap) if (!st.places[id]) w.removeEntity(id);
    known.current = new Map(Object.values(st.places).map((p) => [p.id, p]));
  }, [st.places, ready]);
  // content size: landmarks grow in gentle steps with what their place or district holds
  useEffect(() => {
    if (!ready) return;
    worldRef.current?.setContent(Object.fromEntries(Object.values(st.places).map((p) => [p.id, p.subtree.notes + p.subtree.openTasks + p.counts.doneTasks])));
  }, [st.places, ready]);

  // style -> world + chrome
  useEffect(() => {
    const w = worldRef.current;
    if (w && ready) {
      applyIsland(w, look);
      w.setAccents(style.accents);
    }
    const r = document.documentElement.style;
    r.setProperty('--accent', style.accents.primary);
    r.setProperty('--accent2', style.accents.secondary);
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', look.sky);
    document.body.style.background = look.sky;
  }, [style, ready, look]);

  useEffect(() => {
    setNote(null);
  }, [view]);
  // the note sheet sits beside an in-map sheet; there are none at island zoom
  useEffect(() => {
    if (level === 'region') setNote(null);
  }, [level]);

  // area hover at island zoom -> snippet card (after a short pause, so panning doesn't flicker); closer in, sheets show everything
  useEffect(() => {
    if (phone) return;
    const ok = hover && level === 'region' && !!getState().places[hover];
    const t = setTimeout(() => setPeek(ok ? hover : null), ok ? 220 : 120);
    return () => clearTimeout(t);
  }, [hover, level, phone]);
  useEffect(() => {
    const move = (e: PointerEvent) => {
      if (e.pointerType !== 'touch') pointer.current = { x: e.clientX, y: e.clientY };
    };
    const down = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest?.('.peek, .lbl-more')) setPeek(null);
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
      if (!id || (e.target as HTMLElement).closest('.lbl-more')) return;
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
  // UI6 #4: the label ⋯ button opens the same menu as right-click; phone: the tapped label shows its ⋯
  useEffect(() => {
    const ov = overlayRef.current;
    if (!ov) return;
    const f = (e: MouseEvent) => {
      const btn = (e.target as HTMLElement).closest?.<HTMLElement>('.lbl-more');
      const id = btn?.closest<HTMLElement>('.lbl')?.dataset.id;
      if (!btn || !id || !getState().places[id]) return;
      e.stopPropagation();
      e.preventDefault();
      const r = btn.getBoundingClientRect();
      setPeekMenu(true);
      openMenu(r.left, r.bottom + 4, placeMenuAt(id, r.left, r.bottom, btn), getState().places[id]!.name);
    };
    ov.addEventListener('click', f, true);
    return () => ov.removeEventListener('click', f, true);
  }, []);
  useEffect(() => {
    if (!phone) return;
    document.querySelectorAll('.lbl.opts').forEach((el) => el.classList.remove('opts'));
    if (peek) document.querySelector(`.lbl[data-id="${peek}"]`)?.classList.add('opts');
  }, [peek, phone]);

  const sheetInfo = selected ? placeInfo(st, selected) : null;
  const sheetOpen = view === 'sheet' && !!sheetInfo;
  const noteOpen = view === 'cards' && !!note && level !== 'region';
  useEffect(() => {
    worldRef.current?.setInsets(sheetOpen ? (phone ? { left: 0, bottom: Math.min(sheetH, innerHeight * 0.5) } : { left: 356, bottom: 0 }) : { left: 0, bottom: 0 });
  }, [sheetOpen, phone, sheetH]);

  const closeNote = useCallback(() => setNote(null), []);
  // UI4 #7: the quick box animates out too
  const quickP = usePresence(!!quick);
  const lastQuick = useLast(quick);
  const closeQuick = useCallback(() => setQuick(null), []);
  const openNote = useCallback((placeId: string, itemId: string) => {
    setQuick(null);
    setNote({ placeId, itemId });
  }, []);
  const startMove = useCallback((id: string) => {
    setQuick(null);
    setNote(null);
    setMoving(id);
  }, []);
  // UI6 #4: label ⋯ / right-click menus reach the map's own actions
  useEffect(() => {
    setPlaceActions({
      move: startMove,
      add: (id, x, y) => setQuick({ mode: 'item', target: id, ground: null, x, y }),
    });
  }, [phone, startMove]);

  // a tap on the map: on a thing -> add to it; on open land -> make something new there; drag pans (the camera's job)
  tapRef.current = (t: TapInfo) => {
    const mv = movingRef.current;
    if (mv) {
      setMoving(null);
      if (!t.ground || !t.land) return toast('Pick a spot on land.');
      void movePlace(mv, t.ground.x, t.ground.z).then((err) => err && toast(err, { tone: 'error' }));
      return;
    }
    if (t.id && getState().places[t.id]) return setQuick({ mode: 'item', target: t.id, ground: t.ground, x: t.x, y: t.y });
    if (t.land && t.ground) {
      if (t.level === 'region') return setQuick({ mode: 'area', parent: null, ground: t.ground, x: t.x, y: t.y });
      if (t.near) return setQuick({ mode: 'place', parent: t.near, ground: t.ground, x: t.x, y: t.y });
    }
    setQuick(null);
  };
  // places move at district zoom; areas and districts (UI6) can be moved from the island view too
  useEffect(() => {
    if (level === 'region' && movingRef.current && getState().places[movingRef.current]?.kind === 'place') setMoving(null);
  }, [level]);
  const select = useCallback((id: string | null) => worldRef.current?.select(id), []);
  const go = useCallback((id: string) => {
    const w = worldRef.current;
    if (!w) return;
    if (getState().places[id]) w.select(id);
    else w.flyTo(id);
  }, []);

  const highlight = useCallback((id: string | null) => worldRef.current?.highlight(id), []);
  /** Opens a search result or a freshly added thought: fly to its place (district view), then open its note sheet. */
  const openResult = useCallback(
    (r: Pick<SearchResult, 'id' | 'kind' | 'placeId' | 'attachment'>) => {
      if (isPlaceKind(r.kind)) return go(r.id);
      if (!r.placeId) return;
      void ensureLoaded(r.placeId);
      if (viewRef.current === 'cards') {
        setQuick(null);
        // an attachment hit opens its note's sheet at that file (and page)
        setNote({ placeId: r.placeId, itemId: r.id, att: r.attachment ? { id: r.attachment.id, page: r.attachment.page ?? null } : null });
        focusItem(worldRef.current, r.placeId, r.id);
        return;
      }
      go(r.placeId);
      setTab(r.kind === 'task' ? 'tasks' : 'notes');
      setNoteId(r.kind === 'task' ? null : r.id);
    },
    [go],
  );

  /** A new place was made for a thought: fly to its area so the land rising and the model popping in show. */
  const showGrowth = useCallback((placeId: string) => {
    const w = worldRef.current;
    if (!w) return;
    let id = placeId;
    for (let p = getState().places[id]; p?.parentId; p = getState().places[p.parentId]) id = p.parentId;
    if (getState().places[placeId]?.kind !== 'area') return void setTimeout(() => w.flyTo(id, 1400), 120);
    // a new area: watch the land rise from the island view, then go in
    setTimeout(() => w.flyTo('region', 900), 60); // after the new area is on the map
    const off = w.on('grown', (g) => {
      if (g !== id) return;
      off();
      w.flyTo(id, 1400);
    });
    setTimeout(off, 9000);
  }, []);

  const back = useMemo(() => {
    if (level === 'region') return null;
    if (level === 'place' && selected) {
      const parent = st.places[selected]?.parentId;
      return { text: parent ? placeName(parent) : 'All areas', act: () => select(null) };
    }
    return { text: 'All areas', act: () => worldRef.current?.flyTo('region') };
  }, [level, selected, select, st.places]);

  // UI5 #1: Ctrl/Cmd+Z undo, Ctrl+Y / Ctrl/Cmd+Shift+Z redo (text fields keep the browser's own undo)
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      const k = historyKey(e);
      if (!k || isTyping(e.target)) return;
      e.preventDefault();
      void (k === 'undo' ? undo() : redo());
    };
    addEventListener('keydown', f);
    return () => removeEventListener('keydown', f);
  }, []);

  // Escape: quick box / move -> card -> note -> list -> close sheet -> up a level
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (quick) return setQuick(null);
      if (moving) return setMoving(null);
      if (note && view === 'cards') return setNote(null);
      if ((e.target as HTMLElement).tagName === 'INPUT') return;
      if (noteId) setNoteId(null);
      else if (back) back.act();
    };
    addEventListener('keydown', f);
    return () => removeEventListener('keydown', f);
  }, [noteId, back, note, quick, moving, view]);

  return (
    <div ref={rootRef} className={`map${look.dark ? ' dark' : ''}${look.lightLabels ? ' light-labels' : ''}${phone ? ' phone' : ''}${sheetOpen ? ' sheet-open' : ''}${noteOpen ? ' note-open' : ''}`} data-palette={look.base} data-theme={look.dark ? 'dark' : 'light'} data-level={level} data-ready={ready ? '1' : '0'} data-moving={moving ? '1' : undefined} data-dragging={dragging ? '1' : undefined}>
      <canvas ref={canvasRef} className="map-canvas" aria-label="Map" />
      <div ref={overlayRef} className="labels" />
      <SearchBar onPick={openResult} onAdded={(a: Added) => (a.grew ? showGrowth(a.placeId) : openResult({ id: a.nodeId, kind: 'note', placeId: a.placeId }))} onHighlight={highlight} />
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
      <Sheets world={worldRef.current} level={level} phone={phone} ready={ready} note={noteOpen ? note : null} onOpen={openNote} onCloseNote={closeNote} onMove={startMove} />
      {level === 'place' && <PinLinks />}
      <PinPreview enabled={view === 'cards' && level === 'place' && !phone} />
      {quickP.mounted && lastQuick && <QuickAdd q={lastQuick} state={quickP.state} world={worldRef.current} phone={phone} onClose={closeQuick} />}
      {dragging && (
        <div className={`move-hint drag-hint glass-strong${dragging.ok ? '' : ' bad'}`} role="status">
          {dragging.ok ? `Drop to move ${placeName(dragging.id)}${st.places[dragging.id]?.kind !== 'place' ? ' with everything in it' : ''}` : 'Not here: drop it on land'}
          <span className="lk-esc">Esc cancels</span>
        </div>
      )}
      {moving && (
        <div className="move-hint glass-strong" role="status">
          Click where {placeName(moving)}{st.places[moving]?.kind !== 'place' ? ' and everything in it' : ''} should go
          <CloseX label="Cancel move" onClick={() => setMoving(null)} />
        </div>
      )}
      {peek && !peekMenu && <AreaPeek id={peek} phone={phone} pointer={pointer} onGo={() => (setPeek(null), go(peek))} />}
      <TrayButton onHighlight={highlight} onFocus={(f) => focusItem(worldRef.current, f.placeId, f.itemId)} />
      <Toasts />
      <Ui4Overlays />
      <Picker />
      <UndoBar />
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
