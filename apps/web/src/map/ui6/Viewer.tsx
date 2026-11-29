// UI6b: attachment previews and the maximized viewer.
// - PdfPreview: the first page (or the page a search hit points to) as a compact picture in the note
//   sheet, with the page count and a visible Maximize button; clicking it maximizes too.
// - MaxViewer: a large overlay (near full screen on desktop, full screen on phone) for a PDF (page
//   navigation, zoom, download, open in a new tab) or an image (zoom, download, new tab). ✕ / Esc close.
//   While it is open it swallows key presses so the map's shortcuts (Ctrl+Z, Del, Esc...) do not fire.
// pdf.js comes from ./pdf (lazy chunk) so nothing PDF-related loads until a PDF is shown.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { Attachment } from '@atlas/core/api';
import { Icon } from '../icons';
import { CloseX } from '../ui4/CloseX';
import { Icon6 } from './icons';

const pdfMod = () => import('./pdf');

function usePdf(url: string) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let live = true;
    setError(false);
    pdfMod()
      .then((m) => m.openPdf(url))
      .then((d) => live && setDoc(d))
      .catch(() => live && setError(true));
    return () => {
      live = false;
    };
  }, [url]);
  return { doc, error };
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(Math.round(el.clientWidth)));
    ro.observe(el);
    setW(Math.round(el.clientWidth));
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

const pages = (n: number) => `${n} ${n === 1 ? 'page' : 'pages'}`;

/** The compact PDF preview in the note sheet. */
export function PdfPreview({ a, page, onMax }: { a: Attachment; page: number | null; onMax: (page: number) => void }) {
  const { doc, error } = usePdf(a.url);
  const [box, width] = useWidth<HTMLDivElement>();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState(false);
  const n = doc ? Math.min(Math.max(1, page ?? 1), doc.numPages) : 1;
  useEffect(() => {
    if (!doc || !width || !canvas.current) return;
    let live = true;
    void pdfMod()
      .then((m) => m.renderPage(doc, n, canvas.current!, width))
      .then(() => live && setDrawn(true))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [doc, n, width]);
  const count = doc?.numPages ?? a.pageCount ?? 0;
  return (
    <div className={`ns-pdf${drawn ? ' drawn' : ''}`} ref={box} data-page={n} data-pages={doc?.numPages ?? ''}>
      <button className="ns-pdf-hit" onClick={() => onMax(n)} aria-label={`Maximize ${a.filename}`} title="Open large (maximize)">
        <canvas ref={canvas} aria-hidden="true" />
        {!drawn && <span className="ns-pdf-wait">{error ? 'Can’t show a preview. Download it instead.' : 'Loading preview…'}</span>}
      </button>
      <span className="ns-pdf-chip" aria-hidden="true">
        {count ? (page && page > 1 ? `Page ${n} of ${count}` : pages(count)) : 'PDF'}
      </span>
      <button className="ns-pdf-max" onClick={() => onMax(n)} aria-label={`Maximize ${a.filename}`} title="Maximize">
        <Icon6.maximize />
        <span>Maximize</span>
      </button>
    </div>
  );
}

export interface MaxTarget {
  a: Attachment;
  page: number;
}

const ZOOMS = [0.5, 0.67, 0.8, 1, 1.25, 1.5, 2, 3, 4];

/** The maximized viewer. Rendered into the map root so it sits above every sheet. */
export function MaxViewer({ target, onClose }: { target: MaxTarget; onClose: () => void }) {
  const { a } = target;
  const root = document.querySelector('.map') ?? document.body;
  const dialog = useRef<HTMLDivElement>(null);
  const isPdf = a.kind === 'pdf';
  const [page, setPage] = useState(target.page);
  const [numPages, setNumPages] = useState(0);
  // null = fit to the window; else a factor of the real size (PDF points / image pixels)
  const [zoom, setZoom] = useState<number | null>(null);
  const [fit, setFit] = useState(1);
  const scale = zoom ?? fit;

  const step = useCallback(
    (dir: 1 | -1) => {
      const cur = zoom ?? fit;
      const next = dir > 0 ? ZOOMS.find((z) => z > cur + 0.01) : [...ZOOMS].reverse().find((z) => z < cur - 0.01);
      setZoom(next ?? cur);
    },
    [zoom, fit],
  );
  const go = useCallback((d: number) => setPage((p) => Math.min(Math.max(1, p + d), numPages || 1)), [numPages]);

  // focus moves into the viewer and back to where it was on close
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    dialog.current?.querySelector<HTMLElement>('.ui4-x')?.focus();
    return () => before?.focus?.();
  }, []);

  // keys: handled here and never reach the map (capture phase on window runs before its listeners)
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if (e.key === 'Tab') return;
      e.stopPropagation();
      const k = e.key;
      let used = true;
      if (k === 'Escape') onClose();
      else if (isPdf && (k === 'ArrowRight' || k === 'PageDown')) go(1);
      else if (isPdf && (k === 'ArrowLeft' || k === 'PageUp')) go(-1);
      else if (isPdf && k === 'Home') setPage(1);
      else if (isPdf && k === 'End') setPage(numPages || 1);
      else if (k === '+' || k === '=') step(1);
      else if (k === '-') step(-1);
      else if (k === '0') setZoom(null);
      else used = false;
      if (used) e.preventDefault();
    };
    window.addEventListener('keydown', f, true);
    window.addEventListener('keyup', stop, true);
    return () => {
      window.removeEventListener('keydown', f, true);
      window.removeEventListener('keyup', stop, true);
    };
  }, [go, step, onClose, isPdf, numPages]);

  return createPortal(
    <div className="pv-back" onPointerDown={(e) => e.target === e.currentTarget && onClose()} onWheel={(e) => e.stopPropagation()}>
      <div ref={dialog} className="pv glass-strong" role="dialog" aria-modal="true" aria-label={`${a.filename} (maximized)`} data-kind={a.kind} onPointerDown={(e) => e.stopPropagation()}>
        <div className="pv-top">
          <span className="pv-name" title={a.filename}>
            {a.filename}
          </span>
          {isPdf && (
            <span className="pv-pages" role="group" aria-label="Pages">
              <button className="ns-ib" aria-label="Previous page" title="Previous page (←)" disabled={page <= 1} onClick={() => go(-1)}>
                <Icon6.left />
              </button>
              <span className="pv-pn" aria-live="polite">
                {page} / {numPages || '…'}
              </span>
              <button className="ns-ib" aria-label="Next page" title="Next page (→)" disabled={!numPages || page >= numPages} onClick={() => go(1)}>
                <Icon6.right />
              </button>
            </span>
          )}
          <span className="pv-zoom" role="group" aria-label="Zoom">
            <button className="ns-ib" aria-label="Zoom out" title="Zoom out (−)" onClick={() => step(-1)}>
              <Icon.minus />
            </button>
            <span className="pv-pct">{Math.round(scale * 100)}%</span>
            <button className="ns-ib" aria-label="Zoom in" title="Zoom in (+)" onClick={() => step(1)}>
              <Icon.plus />
            </button>
            <button className={`ns-ib${zoom === null ? ' on' : ''}`} aria-label="Fit to window" title="Fit to window (0)" aria-pressed={zoom === null} onClick={() => setZoom(null)}>
              <Icon6.fit />
            </button>
          </span>
          <span className="pv-acts">
            <a className="ns-ib" href={`${a.url}?download=1`} download={a.filename} aria-label={`Download ${a.filename}`} title="Download">
              <Icon6.download />
            </a>
            <a className="ns-ib" href={a.url} target="_blank" rel="noopener" aria-label="Open in new tab" title="Open in a new tab (the browser’s own viewer, for printing)">
              <Icon6.external />
            </a>
            <CloseX onClick={onClose} />
          </span>
        </div>
        {isPdf ? <PdfPages a={a} page={page} zoom={zoom} onFit={setFit} onPages={setNumPages} /> : <ImageView a={a} zoom={zoom} onFit={setFit} />}
      </div>
    </div>,
    root,
  );
}

const stop = (e: KeyboardEvent) => e.key !== 'Tab' && e.stopPropagation();

function PdfPages({ a, page, zoom, onFit, onPages }: { a: Attachment; page: number; zoom: number | null; onFit: (f: number) => void; onPages: (n: number) => void }) {
  const { doc, error } = usePdf(a.url);
  const [body, width] = useWidth<HTMLDivElement>();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState(0);
  useEffect(() => {
    if (doc) onPages(doc.numPages);
  }, [doc, onPages]);
  useEffect(() => {
    if (!doc || !width || !canvas.current) return;
    let live = true;
    const n = Math.min(page, doc.numPages);
    void (async () => {
      const m = await pdfMod();
      const size = await m.pageSize(doc, n);
      // fit = the page's width in the window (never wider than 1.6x real size), less the padding
      const fit = Math.min((width - 32) / size.w, 1.6);
      if (!live) return;
      onFit(fit);
      await m.renderPage(doc, n, canvas.current!, size.w * (zoom ?? fit));
      if (live) {
        setDrawn(n);
        body.current?.scrollTo({ top: 0 });
      }
    })().catch(() => undefined);
    return () => {
      live = false;
    };
  }, [doc, page, zoom, width, onFit, body]);
  return (
    <div className="pv-body" ref={body} data-page={drawn || undefined}>
      <canvas ref={canvas} className="pv-page" aria-label={`Page ${page}`} role="img" />
      {!drawn && <p className="pv-wait">{error ? 'Can’t show this PDF here. Download it or open it in a new tab.' : 'Loading…'}</p>}
    </div>
  );
}

function ImageView({ a, zoom, onFit }: { a: Attachment; zoom: number | null; onFit: (f: number) => void }) {
  const [body, width] = useWidth<HTMLDivElement>();
  const [nat, setNat] = useState<{ w: number; h: number } | null>(null);
  const [h, setH] = useState(0);
  useLayoutEffect(() => {
    if (body.current) setH(body.current.clientHeight);
  }, [width, body]);
  const fit = nat && width && h ? Math.min((width - 32) / nat.w, (h - 32) / nat.h, 1) : 1;
  useEffect(() => onFit(fit), [fit, onFit]);
  const s = zoom ?? fit;
  return (
    <div className={`pv-body img${zoom === null ? ' fit' : ''}`} ref={body}>
      <img
        className="pv-img"
        src={a.url}
        alt={a.description ?? a.filename}
        style={nat ? { width: Math.round(nat.w * s), height: Math.round(nat.h * s) } : undefined}
        onLoad={(e) => setNat({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
      />
    </div>
  );
}
