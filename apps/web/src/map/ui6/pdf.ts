// UI6b: pdf.js, loaded only when a PDF is shown (its own chunk + a module worker). Renders pages into
// canvases for the note sheet preview and the maximized viewer, the same in every browser (Android
// Chrome shows no PDF in an iframe). Its CMaps / fonts / wasm decoders are fetched from /pdfjs/ (see
// vite.config.ts), all same-origin, so the production CSP needs no change.
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';

type Lib = typeof import('pdfjs-dist');
let lib: Promise<Lib> | null = null;

function loadLib(): Promise<Lib> {
  lib ??= Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')])
    .then(([m, w]) => {
      m.GlobalWorkerOptions.workerSrc = w.default;
      return m;
    })
    .catch((e) => {
      lib = null; // a failed chunk load (offline) can be retried
      throw e;
    });
  return lib;
}

// one open document per file, shared by the preview and the viewer (few files are open at once)
const docs = new Map<string, { doc: Promise<PDFDocumentProxy>; destroy: () => void }>();

export function openPdf(url: string): Promise<PDFDocumentProxy> {
  const hit = docs.get(url);
  if (hit) return hit.doc;
  let destroy = () => {};
  const doc = loadLib().then((m) => {
    const task = m.getDocument({
      url,
      withCredentials: true,
      cMapUrl: '/pdfjs/cmaps/',
      standardFontDataUrl: '/pdfjs/standard_fonts/',
      wasmUrl: '/pdfjs/wasm/',
      iccUrl: '/pdfjs/iccs/',
      // the bundled standard fonts (same look in every browser; Firefox's system substitute had the wrong widths)
      useSystemFonts: false,
      // the page never runs a PDF's own scripts
      enableXfa: false,
    });
    destroy = () => void task.destroy().catch(() => undefined);
    return task.promise;
  });
  doc.catch(() => docs.delete(url));
  docs.set(url, { doc, destroy: () => destroy() });
  if (docs.size > 8) {
    const [old] = docs.keys();
    docs.get(old!)?.destroy();
    docs.delete(old!);
  }
  return doc;
}

/**
 * Renders one page into `canvas` at `cssWidth` CSS pixels wide (sharp on high-DPI screens). Cancels the
 * render that canvas was still doing. Returns the page's CSS size.
 */
const running = new WeakMap<HTMLCanvasElement, RenderTask>();
export async function renderPage(doc: PDFDocumentProxy, n: number, canvas: HTMLCanvasElement, cssWidth: number): Promise<{ w: number; h: number; page: PDFPageProxy }> {
  const page = await doc.getPage(n);
  const base = page.getViewport({ scale: 1 });
  const scale = cssWidth / base.width;
  // cap the backing store (a huge zoom on a phone would run out of canvas memory)
  const dpr = Math.min(window.devicePixelRatio || 1, 3, 8192 / (base.width * scale), 8192 / (base.height * scale));
  const vp = page.getViewport({ scale: scale * dpr });
  running.get(canvas)?.cancel();
  canvas.width = Math.floor(vp.width);
  canvas.height = Math.floor(vp.height);
  canvas.style.width = `${Math.floor(base.width * scale)}px`;
  canvas.style.height = `${Math.floor(base.height * scale)}px`;
  const task = page.render({ canvas, viewport: vp });
  running.set(canvas, task);
  try {
    await task.promise;
  } catch (e) {
    if ((e as { name?: string }).name !== 'RenderingCancelledException') throw e;
  } finally {
    if (running.get(canvas) === task) running.delete(canvas);
  }
  return { w: base.width * scale, h: base.height * scale, page };
}

/** The page's size at scale 1 (PDF points = CSS px at 100 %). */
export async function pageSize(doc: PDFDocumentProxy, n: number): Promise<{ w: number; h: number }> {
  const vp = (await doc.getPage(n)).getViewport({ scale: 1 });
  return { w: vp.width, h: vp.height };
}
