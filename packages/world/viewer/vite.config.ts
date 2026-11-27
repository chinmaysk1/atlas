import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

// Root is packages/world so /assets, /scenes and /viewer are all served as-is.
export default defineConfig({
  root: fileURLToPath(new URL('..', import.meta.url)),
  server: { port: 5190, strictPort: true, open: false },
  clearScreen: false,
});
