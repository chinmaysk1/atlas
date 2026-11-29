// LOCATIONS: where something lives. A note, place, district or area can point at folders and files on the
// user's PC (opened in File Explorer through the atlas-open: link the importer registers) or at links.
// Every action is a visible button: Add, open (the row), Copy, Edit, Remove. Phones and other systems can't
// open a PC folder, so they show the path with Copy.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { checkLocation, guessLocationKind, locationHref, locationName, type Location, type LocationKind } from '@atlas/core/api';
import { Icon } from '../icons';
import { addLocation, editLocation, locationsOf, removeLocation, toast, useStore } from '../store';
import { CloseX } from '../ui4/CloseX';
import { Icon4 } from '../ui4/icons';
import { Icon6 } from './icons';

/** Only a Windows desktop browser can hand an atlas-open: link to Explorer. */
export const canOpenLocal = (): boolean =>
  typeof navigator !== 'undefined' && /Windows NT/.test(navigator.userAgent) && !(typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches && !matchMedia('(pointer: fine)').matches);

const KIND_WORD: Record<LocationKind, string> = { folder: 'Folder', file: 'File', url: 'Link' };
const PLACEHOLDER: Record<LocationKind, string> = { folder: 'C:\\Users\\you\\Music\\Projects\\track1', file: 'C:\\Users\\you\\Music\\track1.flp', url: 'https://…' };

export function KindIcon({ kind }: { kind: LocationKind }) {
  return kind === 'folder' ? <Icon6.folder /> : kind === 'file' ? <Icon6.file /> : <Icon6.globe />;
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // older browsers / no permission: a hidden textarea
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

const copyLocation = async (l: Location) => {
  const ok = await copyText(l.value);
  toast(ok ? (l.kind === 'url' ? 'Copied the link' : 'Copied the path') : 'Could not copy', ok ? {} : { tone: 'error' });
};

interface LocationsProps {
  nodeId: string;
  /** Open the add form right away (the ⋯ menu's "Add location"). */
  adding?: boolean;
  /** Smaller rows without the section header (district sheets). */
  compact?: boolean;
  onFormClosed?: () => void;
}

/** The "Location" section: rows plus the add/edit form. */
export function Locations({ nodeId, adding: startAdding = false, compact = false, onFormClosed }: LocationsProps) {
  const s = useStore();
  const list = locationsOf(s, nodeId);
  const [form, setForm] = useState<'add' | string | null>(startAdding ? 'add' : null);
  useEffect(() => {
    if (startAdding) setForm('add');
  }, [startAdding]);
  const open = canOpenLocal();
  const close = () => {
    setForm(null);
    onFormClosed?.();
  };
  if (compact && !list.length && !form) return null;
  return (
    <div className={compact ? 'loc-sec compact' : 'ns-sec loc-sec'} data-locations={nodeId}>
      {!compact && (
        <div className="ns-sec-h">
          <span>Location</span>
          {form !== 'add' && (
            <button className="ns-btn" onClick={() => setForm('add')} title="Point to a folder or file on this PC, or a link">
              <Icon.plus />
              Add
            </button>
          )}
        </div>
      )}
      {!compact && !list.length && form !== 'add' && <p className="ns-none">No location yet. Add the folder, file or link where this lives.</p>}
      {list.map((l) =>
        form === l.id ? (
          <LocationForm
            key={l.id}
            initial={l}
            onCancel={close}
            onSave={(v) => {
              editLocation(nodeId, { ...l, ...v });
              close();
            }}
          />
        ) : (
          <LocationRow
            key={l.id}
            loc={l}
            open={open}
            onEdit={() => setForm(l.id)}
            onRemove={() => removeLocation(nodeId, l.id)}
            // district sheets are narrow: Copy plus one button that opens the full card (edit, remove, add)
            onManage={compact ? (el) => locationsAt(nodeId, el, false) : undefined}
          />
        ),
      )}
      {form === 'add' && (
        <LocationForm
          onCancel={close}
          onSave={(v) => {
            addLocation(nodeId, v);
            close();
          }}
        />
      )}
    </div>
  );
}

function LocationRow({ loc, open, onEdit, onRemove, onManage }: { loc: Location; open: boolean; onEdit: () => void; onRemove: () => void; onManage?: (el: Element) => void }) {
  const name = locationName(loc);
  const local = loc.kind !== 'url';
  const linkable = !local || open;
  const tip = local ? `${loc.value}\nClick to show in File Explorer` : `${loc.value}\nOpens in a new tab`;
  return (
    <div className="loc-row" data-loc={loc.id} data-kind={loc.kind}>
      <span className="ic" aria-hidden="true">
        <KindIcon kind={loc.kind} />
      </span>
      <span className="tx">
        {linkable ? (
          <a className="tt" href={locationHref(loc)} {...(local ? {} : { target: '_blank', rel: 'noopener noreferrer' })} title={tip} aria-label={`${local ? 'Show in File Explorer' : 'Open link'}: ${name}`}>
            {name}
          </a>
        ) : (
          <span className="tt" title={loc.value}>
            {name}
          </span>
        )}
        {/* no hover on phones (and nothing to click on other systems): the path is shown */}
        {!open && local && <span className="tc path">{loc.value}</span>}
      </span>
      <button className="ib" aria-label={`Copy ${local ? 'path' : 'link'} of ${name}`} title={local ? 'Copy path' : 'Copy link'} onClick={() => void copyLocation(loc)}>
        <Icon6.copy />
      </button>
      {onManage ? (
        <button className="ib" aria-label={`Edit locations (${name})`} title="Edit, remove or add locations" onClick={(e) => onManage(e.currentTarget)}>
          <Icon4.pencil />
        </button>
      ) : (
        <>
          <button className="ib" aria-label={`Edit location ${name}`} title="Edit" onClick={onEdit}>
            <Icon4.pencil />
          </button>
          <button className="ib" aria-label={`Remove location ${name}`} title="Remove (Undo brings it back)" onClick={onRemove}>
            <Icon.trash />
          </button>
        </>
      )}
    </div>
  );
}

interface FormValue {
  kind: LocationKind;
  value: string;
  label: string | null;
}

export function LocationForm({ initial, onSave, onCancel, saveLabel = 'Save' }: { initial?: FormValue; onSave: (v: FormValue) => void; onCancel: () => void; saveLabel?: string }) {
  const [kind, setKind] = useState<LocationKind>(initial?.kind ?? 'folder');
  const [picked, setPicked] = useState(!!initial);
  const [value, setValue] = useState(initial?.value ?? '');
  const [label, setLabel] = useState(initial?.label ?? '');
  const [error, setError] = useState<string | null>(null);
  const valueRef = useRef<HTMLInputElement>(null);
  useEffect(() => valueRef.current?.focus(), []);
  const kinds: LocationKind[] = ['folder', 'file', 'url'];
  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    const c = checkLocation(kind, value);
    if (!c.ok) return setError(c.error);
    onSave({ kind, value: c.value, label: label.trim() || null });
  };
  return (
    <form
      className="loc-form"
      onSubmit={submit}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onCancel();
        }
      }}
      onPointerDown={(e) => e.stopPropagation()}
      aria-label={initial ? 'Edit location' : 'Add location'}
    >
      <div className="seg loc-kind" role="tablist" aria-label="Kind">
        <span className="thumb" style={{ transform: `translateX(${kinds.indexOf(kind) * 100}%)` }} />
        {kinds.map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={kind === k}
            onClick={() => {
              setKind(k);
              setPicked(true);
              setError(null);
            }}
          >
            {KIND_WORD[k]}
          </button>
        ))}
      </div>
      <input
        ref={valueRef}
        className="loc-in"
        value={value}
        onChange={(e) => {
          const v = e.target.value;
          setValue(v);
          setError(null);
          // a pasted link or file path picks its kind, until the user picks one
          if (!picked && v.trim()) setKind(guessLocationKind(v));
        }}
        placeholder={PLACEHOLDER[kind]}
        aria-label={kind === 'url' ? 'Link' : `${KIND_WORD[kind]} path`}
        aria-invalid={!!error}
        spellCheck={false}
        autoComplete="off"
        maxLength={2010}
      />
      <input className="loc-in" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Name (optional)" aria-label="Name (optional)" maxLength={120} />
      {error && (
        <p className="loc-err" role="alert">
          {error}
        </p>
      )}
      <div className="loc-acts">
        <button type="button" className="btn sm" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="btn sm pri" disabled={!value.trim()}>
          {saveLabel}
        </button>
      </div>
    </form>
  );
}

/* ------------------------------------------------------------------ popover (areas, districts, place menus) */

interface PopReq {
  nodeId: string;
  x: number;
  y: number;
  adding: boolean;
}
let cur: PopReq | null = null;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
export const closeLocations = () => {
  if (!cur) return;
  cur = null;
  emit();
};
/** Opens the locations card of a node near an element (below it). */
export function locationsAt(nodeId: string, el: Element | null, adding: boolean) {
  const r = el?.getBoundingClientRect();
  cur = { nodeId, x: r ? r.left + r.width / 2 : innerWidth / 2, y: r ? r.bottom + 6 : innerHeight / 3, adding };
  emit();
}

export function LocationsPopover() {
  const req = useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => cur,
  );
  return req ? <PopBox key={`${req.nodeId}:${req.x}:${req.y}`} req={req} /> : null;
}

function PopBox({ req }: { req: PopReq }) {
  const s = useStore();
  const ref = useRef<HTMLDivElement>(null);
  const name = s.nodes[req.nodeId]?.title ?? s.places[req.nodeId]?.name ?? '';
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth, h = el.offsetHeight;
    const x = Math.min(Math.max(8, req.x - w / 2), innerWidth - w - 8);
    const y = req.y + h > innerHeight - 8 ? Math.max(8, innerHeight - h - 8) : req.y;
    el.style.transform = `translate3d(${Math.round(x)}px,${Math.round(y)}px,0)`;
  });
  useEffect(() => {
    const down = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && !(e.target as Element).closest?.('.toasts, .toast') && closeLocations();
    // capture, so the map's own Escape (zoom out a level) never sees it; an open form cancels itself first
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || (e.target as Element | null)?.closest?.('.loc-form')) return;
      e.stopPropagation();
      closeLocations();
    };
    const t = setTimeout(() => document.addEventListener('pointerdown', down, true));
    addEventListener('keydown', key, true);
    return () => {
      clearTimeout(t);
      document.removeEventListener('pointerdown', down, true);
      removeEventListener('keydown', key, true);
    };
  }, []);
  return (
    <div ref={ref} className="loc-pop glass-strong" role="dialog" aria-label={`Locations of ${name}`} onPointerDown={(e) => e.stopPropagation()}>
      <div className="loc-pop-top">
        <span className="loc-pop-title">
          <Icon6.pin />
          <span>{name}</span>
        </span>
        <CloseX label="Close" onClick={closeLocations} />
      </div>
      <Locations nodeId={req.nodeId} adding={req.adding} />
    </div>
  );
}
