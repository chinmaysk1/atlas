import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SearchResult } from '@atlas/core/api';
import type { WorldPlace } from '@atlas/core/api';
import { engineEntity, engineLandmark, enginePin, toEngineData, toLatLon } from '../data/frame';
import type { Accents, PaletteId, TapInfo, ZoomLevel } from '../world/types';
import { World } from '../world/World';
import { Icon } from './icons';
import { Tap } from './HapticTap';
import { levelTicker } from '../haptics';
import { SearchBar, type Added } from './SearchBar';
import { AreaPeek } from './AreaPeek';
import { PinLinks, PinPreview } from './scene';
import { SettingsButton } from './Settings';
import { ensureLoaded, getState, isPlaceKind, movePlace, placeName, redo, toast, undo, updateSettings, useStore } from './store';
import { historyKey, isTyping } from './history';
import { Sheets } from './Sheets';
import { QuickAdd, type Quick } from './QuickAdd';
import { Toasts } from './Toasts';
import { TrayButton } from './Tray';
import { TodoButton } from './todo/TodoPanel';
import { CloseX } from './ui4/CloseX';
import { Ui4Overlays } from './ui4/Overlays';
import { applyIsland, useLook } from './ui4/look';
import { focusItem } from './ui4/focus';
import { useItemLinks } from './deeplink';
import { syncPushOnStart } from '../notifications';
import { Picker } from './ui6/Picker';
import { LocationsPopover } from './ui6/Locations';
import { UndoBar } from './ui6/UndoBar';
import { placeMenuAt, setPlaceActions } from './ui6/actions';
import { closeMenu, openMenu } from './ui4/overlay';
import { useLast, usePresence } from './ui4/presence';
import { installZoomGestures } from './drag/gestures';
import { actionInProgress, dismissActions } from './drafts';
import './map.css';
import './cards.css';
import './p2.css';
import './tokens.css';
import './p3.css';
import './ui4-world.css';
import './ui4-panels.css';
import './ui5.css';
import './ui6.css';
import './phone.css';
import './due/due.css';

interface Style {
  palette: PaletteId;
  accents: Accents;
}

const HOLD_HINT_KEY = 'atlas.holdHint';
const holdHintSeen = () => {
  try {
    return localStorage.getItem(HOLD_HINT_KEY) === '1';
  } catch {
    return false;
  }
};
const holdHintDone = () => {
  try {
    localStorage.setItem(HOLD_HINT_KEY, '1');
  } catch {
    /* storage blocked */
  }
};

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
  const phone = usePhone();
  const st = useStore();
  // the look and the place view are saved on the server (and cached for offline starts)
  const style: Style = useMemo(
    () => ({ palette: st.settings?.palette ?? 'day', accents: { primary: st.settings?.primary ?? '#0a84ff', secondary: st.settings?.secondary ?? '#34c759' } }),
    [st.settings?.palette, st.settings?.primary, st.settings?.secondary],
  );
  // UI4 #10: site theme and island style are separate (ui4/look.ts)
  const look = useLook(st.settings);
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
  // FREE-PLACEMENT: phones get a one-time hint that places move by press and hold
  const [holdHint, setHoldHint] = useState(false);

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
      w.on('zoomLevel', levelTicker()),
      w.on('hover', setHover),
      w.on('select', (id) => {
        setSelected(id);
        if (id) void ensureLoaded(id);
      }),
      w.on('pin', ({ pinId, placeId }) => {
        void ensureLoaded(placeId);
        setQuick(null);
        setNote({ placeId, itemId: pinId });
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
        if (!d.ok || !d.ground) return toast('That’s off the map. Drop it closer to the island.');
        holdHintDone();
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
  // APPROVE-SIZE: landmark rows added or removed anywhere (a new Cal Poly district brings its campus)
  useEffect(() => {
    const w = worldRef.current;
    if (!w || !ready) return;
    const have = new Set(w.landmarkIds);
    const now = new Set(st.landmarks.map((l) => l.id));
    for (const l of st.landmarks) if (!have.has(l.id)) void w.addLandmark(engineLandmark(l));
    for (const id of have) if (!now.has(id)) w.removeLandmark(id);
  }, [st.landmarks, st.places, ready]);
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

  // the hold-to-move hint: once per device, when places are on screen (district zoom), until dismissed or used
  useEffect(() => {
    if (!phone || !ready || level === 'region' || holdHintSeen()) return;
    const t = setTimeout(() => setHoldHint(true), 900);
    return () => clearTimeout(t);
  }, [phone, ready, level]);
  useEffect(() => {
    if (!holdHint) return;
    const t = setTimeout(() => (setHoldHint(false), holdHintDone()), 9000);
    return () => clearTimeout(t);
  }, [holdHint]);
  useEffect(() => {
    if (dragging) setHoldHint(false);
  }, [dragging]);

  const noteOpen = !!note && level !== 'region';
  // UI6b: a blank world (no areas at all, e.g. after a wipe): say how to start
  const blank = ready && !Object.values(st.places).some((p) => p.kind === 'area');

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

  // PHONE PASS: was something in progress when the finger went down (typing, search, an add box, a menu)?
  // Then the tap only gets you out of it (typed text stays as a draft); nothing new opens.
  const busyAtDown = useRef(false);
  useEffect(() => {
    const root = rootRef.current!;
    const down = (e: PointerEvent) => {
      if (e.target === canvasRef.current) busyAtDown.current = actionInProgress();
    };
    root.addEventListener('pointerdown', down, true);
    return () => root.removeEventListener('pointerdown', down, true);
  }, []);

  // a tap on the map: on a thing -> add to it; on open land -> make something new there; drag pans (the camera's job)
  tapRef.current = (t: TapInfo) => {
    if (busyAtDown.current && !movingRef.current) {
      busyAtDown.current = false;
      dismissActions();
      closeMenu();
      setQuick(null);
      return;
    }
    const mv = movingRef.current;
    if (mv) {
      setMoving(null);
      // FREE-PLACEMENT: anywhere on the map (sea: an island rises; a slope: a terrace)
      if (!t.ground || !t.land) return toast('That’s off the map. Drop it closer to the island.');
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
      setQuick(null);
      // an attachment hit opens its note's sheet at that file (and page)
      setNote({ placeId: r.placeId, itemId: r.id, att: r.attachment ? { id: r.attachment.id, page: r.attachment.page ?? null } : null });
      focusItem(worldRef.current, r.placeId, r.id);
    },
    [go],
  );

  // a tap on a reminder notification opens its task (and this device's push address is kept fresh)
  useItemLinks(openResult, ready);
  useEffect(syncPushOnStart, []);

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
      if (note) return setNote(null);
      if ((e.target as HTMLElement).tagName === 'INPUT') return;
      if (back) back.act();
    };
    addEventListener('keydown', f);
    return () => removeEventListener('keydown', f);
  }, [back, note, quick, moving]);

  return (
    <div ref={rootRef} className={`map${look.dark ? ' dark' : ''}${look.lightLabels ? ' light-labels' : ''}${phone ? ' phone' : ''}${noteOpen ? ' note-open' : ''}`} data-palette={look.base} data-theme={look.dark ? 'dark' : 'light'} data-level={level} data-ready={ready ? '1' : '0'} data-moving={moving ? '1' : undefined} data-dragging={dragging ? '1' : undefined}>
      <canvas ref={canvasRef} className="map-canvas" aria-label="Map" />
      <div ref={overlayRef} className="labels" />
      <SearchBar onPick={openResult} onAdded={(a: Added) => (a.grew ? showGrowth(a.placeId) : openResult({ id: a.nodeId, kind: 'note', placeId: a.placeId }))} onHighlight={highlight} />
      {back && (
        <button className="glass back" onClick={back.act}>
          <Icon.back />
          <span>{back.text}</span>
        </button>
      )}
      <Sheets world={worldRef.current} level={level} phone={phone} ready={ready} note={noteOpen ? note : null} onOpen={openNote} onCloseNote={closeNote} onMove={startMove} />
      {blank && !quick && (
        <div className="blank-hint glass-strong" role="status">
          <b>Your island is empty</b>
          <span>Click anywhere on the map to raise your first area, or type a thought in the search bar.</span>
        </div>
      )}
      {level === 'place' && <PinLinks />}
      <PinPreview enabled={level === 'place' && !phone} />
      {quickP.mounted && lastQuick && <QuickAdd q={lastQuick} state={quickP.state} world={worldRef.current} phone={phone} onClose={closeQuick} />}
      {dragging && (
        <div className={`move-hint drag-hint glass-strong${dragging.ok ? '' : ' bad'}`} role="status">
          {dragging.ok ? `Drop to move ${placeName(dragging.id)}${st.places[dragging.id]?.kind !== 'place' ? ' with everything in it' : ''}` : 'Off the map: drop it closer to the island'}
          {!phone && <span className="lk-esc">Esc cancels</span>}
        </div>
      )}
      {holdHint && !dragging && !moving && !quick && (
        <div className="move-hint hold-hint glass-strong" role="status">
          <Icon.move />
          <span>Press and hold a place to move it</span>
          <CloseX label="Got it" onClick={() => (setHoldHint(false), holdHintDone())} />
        </div>
      )}
      {moving && (
        <div className="move-hint glass-strong" role="status">
          Click where {placeName(moving)}{st.places[moving]?.kind !== 'place' ? ' and everything in it' : ''} should go
          <CloseX label="Cancel move" onClick={() => setMoving(null)} />
        </div>
      )}
      {peek && !peekMenu && <AreaPeek id={peek} phone={phone} pointer={pointer} onGo={() => (setPeek(null), go(peek))} />}
      <TodoButton phone={phone} onOpen={(placeId, id) => openResult({ id, kind: 'task', placeId })} />
      <TrayButton onHighlight={highlight} onFocus={(f) => focusItem(worldRef.current, f.placeId, f.itemId)} />
      <Toasts />
      <Ui4Overlays />
      <Picker />
      <LocationsPopover />
      <UndoBar />
      <div className="zoom">
        <Tap className="glass compass" aria-label="Reset to north" title="Reset to north" onClick={() => worldRef.current?.resetNorth()}>
          <span ref={compassRef} className="needle">
            <Icon.compass />
          </span>
        </Tap>
        <div className="glass zpill">
          <Tap aria-label="Zoom in" onClick={() => worldRef.current?.zoomIn()}>
            <Icon.plus />
          </Tap>
          <hr />
          <Tap aria-label="Zoom out" onClick={() => worldRef.current?.zoomOut()}>
            <Icon.minus />
          </Tap>
        </div>
      </div>
      <SettingsButton
        style={style}
        setPalette={(palette) => updateSettings({ palette })}
        setAccents={(accents) => updateSettings({ primary: accents.primary, secondary: accents.secondary })}
        username={username}
        onSignOut={onSignOut}
      />
      {!ready && !noGL && <div className="loading" aria-hidden="true" />}
      {noGL && <p className="nogl">The map needs WebGL, which this browser has turned off.</p>}
    </div>
  );
}
