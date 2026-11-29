import { cpSync, createReadStream, existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, normalize, resolve, sep } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

// UI6b: pdf.js (lazy chunk) fetches its CMaps, standard fonts, wasm image decoders and ICC profiles
// from /pdfjs/ at runtime, only when a PDF is shown. Copied into dist on build, served from
// node_modules in dev.
const pdfjsRoot = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
const PDFJS_DIRS = ['cmaps', 'standard_fonts', 'wasm', 'iccs'];

function pdfjsDev(): Plugin {
  return {
    name: 'atlas-pdfjs-data-dev',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/pdfjs/', (req, res, next) => {
        const rel = normalize(decodeURIComponent((req.url ?? '').split('?')[0]!)).replace(/^[\\/]+/, '');
        const file = join(pdfjsRoot, rel);
        if (!PDFJS_DIRS.includes(rel.split(sep)[0]!) || !file.startsWith(pdfjsRoot + sep) || !existsSync(file) || statSync(file).isDirectory()) return next();
        createReadStream(file).pipe(res);
      });
    },
  };
}

function pdfjsBuild(): Plugin {
  let outDir = 'dist';
  return {
    name: 'atlas-pdfjs-data-build',
    // only a real build (vitest runs vite in serve mode and would copy into its own dummy outDir)
    apply: 'build',
    configResolved(c) {
      outDir = resolve(c.root, c.build.outDir);
    },
    closeBundle() {
      for (const d of PDFJS_DIRS) cpSync(join(pdfjsRoot, d), join(outDir, 'pdfjs', d), { recursive: true });
    },
  };
}

export default defineConfig({
  plugins: [react(), pdfjsDev(), pdfjsBuild()],
  server: { proxy: { '/api': 'http://localhost:3000' } },
  build: { outDir: 'dist', sourcemap: false },
});
