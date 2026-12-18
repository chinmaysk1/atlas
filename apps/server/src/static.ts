import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import type { Handler } from 'hono';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  // UI6b: the pdf.js worker is an ES module (.mjs) and must be served as JavaScript; its image decoders are wasm
  '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

/** Serves the built web app with an SPA fallback to index.html. */
export function staticHandler(root: string): Handler {
  const base = normalize(root);
  return async (c) => {
    const path = normalize(join(base, decodeURIComponent(new URL(c.req.url).pathname)));
    if (path !== base && !path.startsWith(base + sep)) return c.text('Not found', 404);
    let file = path;
    try {
      if ((await stat(file)).isDirectory()) file = join(file, 'index.html');
    } catch {
      // a missing build file (an old tab asking for a bundle a deploy replaced) is a 404, never the page
      if (/^[\/](assets|pdfjs)[\/]/.test(path.slice(base.length))) return c.text('Not found', 404, { 'Cache-Control': 'no-store' });
      file = join(base, 'index.html'); // SPA route
    }
    try {
      const body = await readFile(file);
      const hashed = file.includes(`${sep}assets${sep}`);
      return c.body(body, 200, {
        'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
        'Cache-Control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
      });
    } catch {
      return c.text('Not found', 404);
    }
  };
}
