// UI round 4 icons (same 16 px line style as ../icons.tsx).
const P = { fill: 'none', stroke: 'currentColor', strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

export const Icon4 = {
  pencil: () => (
    <svg viewBox="0 0 16 16" {...P} strokeWidth={1.5}>
      <path d="M10.6 2.9l2.5 2.5M3 13l.6-3.1 7.6-7.6a1.1 1.1 0 0 1 1.6 0l.9.9a1.1 1.1 0 0 1 0 1.6L6.1 12.4 3 13z" />
    </svg>
  ),
  more: () => (
    <svg viewBox="0 0 16 16" fill="currentColor" stroke="none">
      <circle cx="3.4" cy="8" r="1.35" />
      <circle cx="8" cy="8" r="1.35" />
      <circle cx="12.6" cy="8" r="1.35" />
    </svg>
  ),
  palette: () => (
    <svg viewBox="0 0 16 16" {...P} strokeWidth={1.5}>
      <path d="M8 2.2a5.8 5.8 0 1 0 0 11.6c.9 0 1.3-.6 1.1-1.3-.3-.9.3-1.7 1.2-1.7h1.4a2.1 2.1 0 0 0 2.1-2.1A6.2 6.2 0 0 0 8 2.2z" />
      <circle cx="5.2" cy="7" r=".6" fill="currentColor" />
      <circle cx="7.6" cy="5" r=".6" fill="currentColor" />
      <circle cx="10.4" cy="5.8" r=".6" fill="currentColor" />
    </svg>
  ),
};
