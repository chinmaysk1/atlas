// UI6 #2: a note's attachments in the note sheet: the list with inline viewers (images, PDFs, video,
// audio; other files download), "+ Attach" (file picker; phones offer camera and photos there), upload
// progress, plain errors, remove with Undo. Dropping files anywhere on the note sheet attaches them too.
import { useEffect, useRef, useState } from 'react';
import type { Attachment } from '@atlas/core/api';
import { Icon } from '../icons';
import { dismissUpload, fileSize, loadAttachments, removeAttachment, uploadFiles, useStore } from '../store';
import { Icon6 } from './icons';

export interface AttachFocus {
  id: string;
  page: number | null;
}

const INLINE = new Set(['image', 'pdf', 'video', 'audio']);

export function Attachments({ nodeId, focus }: { nodeId: string; focus?: AttachFocus | null }) {
  const s = useStore();
  const list = s.attachments[nodeId];
  const ups = s.uploads.filter((u) => u.nodeId === nodeId);
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [page, setPage] = useState<Record<string, number>>({});
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void loadAttachments(nodeId);
  }, [nodeId]);

  // a search hit in a file: open that file at its page and bring it into view
  useEffect(() => {
    if (!focus) return;
    setOpen((o) => ({ ...o, [focus.id]: true }));
    if (focus.page) setPage((p) => ({ ...p, [focus.id]: focus.page! }));
    let tries = 0;
    const show = () => {
      const el = root.current?.querySelector<HTMLElement>(`[data-att="${focus.id}"]`);
      const box = el?.closest<HTMLElement>('.ns-scroll');
      if (el && box) {
        box.scrollTo({ top: Math.max(0, el.offsetTop - box.offsetTop - 8), behavior: 'smooth' });
        el.classList.add('ui4-pulse');
        setTimeout(() => el.classList.remove('ui4-pulse'), 2400);
      } else if (tries++ < 30) setTimeout(show, 120);
    };
    show();
  }, [focus]);

  return (
    <div className="ns-sec ns-atts" ref={root}>
      <div className="ns-sec-h">
        <span>Attachments{list?.length ? ` · ${list.length}` : ''}</span>
        <button className="ns-btn" onClick={() => input.current?.click()} title="Attach files (or drop them on this sheet)">
          <Icon6.clip />
          Attach
        </button>
        <input
          ref={input}
          type="file"
          multiple
          hidden
          aria-label="Attach files"
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = '';
            if (files.length) void uploadFiles(nodeId, files);
          }}
        />
      </div>
      {ups.map((u) => (
        <div key={u.key} className={`ns-up${u.error ? ' err' : ''}`} role={u.error ? 'alert' : 'status'}>
          {u.error ? (
            <>
              <span className="t">{u.error}</span>
              <button aria-label="Dismiss" title="Dismiss" onClick={() => dismissUpload(u.key)}>
                <Icon.x />
              </button>
            </>
          ) : (
            <>
              <span className="t">
                Uploading {u.name} · {fileSize(u.size)}
              </span>
              <span className="bar" aria-label={`${Math.round(u.progress * 100)}%`}>
                <i style={{ width: `${Math.round(u.progress * 100)}%` }} />
              </span>
            </>
          )}
        </div>
      ))}
      {list === undefined && !ups.length && <p className="ns-none">Loading…</p>}
      {list?.length === 0 && !ups.length && <p className="ns-none">No files yet. Attach images, PDFs, videos or any file, or drop them here.</p>}
      {list?.map((a) => (
        <Item key={a.id} a={a} open={open[a.id] ?? a.kind === 'image'} page={page[a.id] ?? null} toggle={() => setOpen((o) => ({ ...o, [a.id]: !(o[a.id] ?? a.kind === 'image') }))} />
      ))}
    </div>
  );
}

function Item({ a, open, page, toggle }: { a: Attachment; open: boolean; page: number | null; toggle: () => void }) {
  const inline = INLINE.has(a.kind);
  // text extraction runs right away on the server; descriptions come with the next agent run
  const status = a.textStatus === 'pending' ? 'Reading…' : a.describeStatus === 'pending' ? 'Description on the next agent run' : '';
  const meta = [fileSize(a.size), a.pageCount ? `${a.pageCount} ${a.pageCount === 1 ? 'page' : 'pages'}` : '', status].filter(Boolean).join(' · ');
  return (
    <div className="ns-att" data-att={a.id} data-kind={a.kind}>
      <div className="ns-att-row">
        <span className="ic" aria-hidden="true">
          <KindIcon kind={a.kind} />
        </span>
        <span className="tx">
          {inline ? (
            <button className="tt" onClick={toggle} aria-expanded={open} title={open ? 'Hide preview' : 'Show it here'}>
              {a.filename}
            </button>
          ) : (
            <a className="tt" href={`${a.url}?download=1`} download={a.filename} title="Download">
              {a.filename}
            </a>
          )}
          <span className="tc">{meta}</span>
        </span>
        {inline && (
          <button className="ib" aria-label={open ? `Hide ${a.filename}` : `Show ${a.filename}`} title={open ? 'Hide preview' : 'Show it here'} onClick={toggle}>
            <Icon6.eye />
          </button>
        )}
        <a className="ib" href={`${a.url}?download=1`} download={a.filename} aria-label={`Download ${a.filename}`} title="Download">
          <Icon6.download />
        </a>
        <button className="ib" aria-label={`Remove ${a.filename}`} title="Remove (Undo brings it back)" onClick={() => void removeAttachment(a.id)}>
          <Icon.trash />
        </button>
      </div>
      {open && inline && <Viewer a={a} page={page} />}
      {a.description && <p className="ns-desc">{a.description}</p>}
    </div>
  );
}

function Viewer({ a, page }: { a: Attachment; page: number | null }) {
  if (a.kind === 'image') return <img className="ns-view img" src={a.url} alt={a.description ?? a.filename} loading="lazy" />;
  if (a.kind === 'video') return <video className="ns-view" src={a.url} controls preload="metadata" />;
  if (a.kind === 'audio') return <audio className="ns-view audio" src={a.url} controls preload="metadata" />;
  // the browser's own PDF viewer, at the page a search hit points to
  return <iframe key={page ?? 0} className="ns-view pdf" src={`${a.url}${page ? `#page=${page}` : ''}`} title={a.filename} />;
}

function KindIcon({ kind }: { kind: Attachment['kind'] }) {
  if (kind === 'image') return <Icon6.image />;
  if (kind === 'video') return <Icon6.video />;
  if (kind === 'audio') return <Icon6.audio />;
  return <Icon6.file />;
}

/** Drag-and-drop files onto the note sheet. Returns the handlers and whether files are over it. */
export function useFileDrop(nodeId: string | null) {
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  const hasFiles = (e: React.DragEvent) => [...e.dataTransfer.types].includes('Files');
  return {
    over,
    handlers: {
      onDragEnter: (e: React.DragEvent) => {
        if (!nodeId || !hasFiles(e)) return;
        e.preventDefault();
        depth.current++;
        setOver(true);
      },
      onDragOver: (e: React.DragEvent) => {
        if (!nodeId || !hasFiles(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      },
      onDragLeave: () => {
        if (--depth.current <= 0) {
          depth.current = 0;
          setOver(false);
        }
      },
      onDrop: (e: React.DragEvent) => {
        if (!nodeId || !hasFiles(e)) return;
        e.preventDefault();
        depth.current = 0;
        setOver(false);
        const files = [...e.dataTransfer.files];
        if (files.length) void uploadFiles(nodeId, files);
      },
    },
  };
}
