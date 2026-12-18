import '@fontsource-variable/inter';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';
import './keyboard';
import './tapdebug';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Installable app: the service worker keeps the shell and world files (never /api).
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  });
}

// A tab left open across a deploy asks for a lazy bundle that is gone (e.g. the PDF preview): load the
// new version. At most once a minute, only online, and never while something is being typed.
addEventListener('vite:preloadError', () => {
  const el = document.activeElement;
  const typing = el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement || (el instanceof HTMLElement && el.isContentEditable);
  if (typing || !navigator.onLine) return;
  const last = Number(sessionStorage.getItem('atlas-reloaded') ?? 0);
  if (Date.now() - last < 60_000) return;
  sessionStorage.setItem('atlas-reloaded', String(Date.now()));
  location.reload();
});
