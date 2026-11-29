// UI round 6 icons (same 16 px line style as ../icons.tsx).
const P = { fill: 'none', stroke: 'currentColor', strokeLinecap: 'round', strokeLinejoin: 'round', strokeWidth: 1.5 } as const;

export const Icon6 = {
  clip: () => (
    <svg viewBox="0 0 16 16" {...P}>
      <path d="M13.2 7.6l-5.4 5.4a3.3 3.3 0 0 1-4.7-4.7l5.6-5.6a2.2 2.2 0 0 1 3.1 3.1L6.3 11.3a1.1 1.1 0 0 1-1.6-1.6l5-5" />
    </svg>
  ),
  file: () => (
    <svg viewBox="0 0 16 16" {...P}>
      <path d="M9.2 1.8H4.3a1 1 0 0 0-1 1v10.4a1 1 0 0 0 1 1h7.4a1 1 0 0 0 1-1V5.3L9.2 1.8z" />
      <path d="M9.2 1.8v3.5h3.5M5.6 8.4h4.8M5.6 10.9h4.8" />
    </svg>
  ),
  image: () => (
    <svg viewBox="0 0 16 16" {...P}>
      <rect x="2" y="2.8" width="12" height="10.4" rx="1.4" />
      <circle cx="5.7" cy="6.3" r="1.1" />
      <path d="M2.4 11.6l3.4-3.1 2.6 2.3 2-1.7 3.2 2.8" />
    </svg>
  ),
  video: () => (
    <svg viewBox="0 0 16 16" {...P}>
      <rect x="1.8" y="3.6" width="9" height="8.8" rx="1.3" />
      <path d="M10.8 7l3.4-2v6l-3.4-2" />
    </svg>
  ),
  audio: () => (
    <svg viewBox="0 0 16 16" {...P}>
      <path d="M6 11.6V3.4l7-1.4v8.2" />
      <circle cx="4.4" cy="11.8" r="1.7" />
      <circle cx="11.4" cy="10.4" r="1.7" />
    </svg>
  ),
  download: () => (
    <svg viewBox="0 0 16 16" {...P}>
      <path d="M8 2.4v8M4.8 7.4L8 10.6l3.2-3.2M2.8 13.4h10.4" />
    </svg>
  ),
  eye: () => (
    <svg viewBox="0 0 16 16" {...P}>
      <path d="M1.6 8s2.4-4.6 6.4-4.6S14.4 8 14.4 8s-2.4 4.6-6.4 4.6S1.6 8 1.6 8z" />
      <circle cx="8" cy="8" r="1.9" />
    </svg>
  ),
  // UI6b: maximize viewer
  maximize: () => (
    <svg viewBox="0 0 16 16" {...P}>
      <path d="M9.6 2.4h4v4M6.4 13.6h-4v-4M13.6 2.4L9.2 6.8M2.4 13.6l4.4-4.4" />
    </svg>
  ),
  external: () => (
    <svg viewBox="0 0 16 16" {...P}>
      <path d="M9.4 2.4h4.2v4.2M13.6 2.4L7.6 8.4M11.6 9.6v3a1 1 0 0 1-1 1H3.4a1 1 0 0 1-1-1V5.4a1 1 0 0 1 1-1h3" />
    </svg>
  ),
  left: () => (
    <svg viewBox="0 0 16 16" {...P}>
      <path d="M10 3.2L5.2 8l4.8 4.8" />
    </svg>
  ),
  right: () => (
    <svg viewBox="0 0 16 16" {...P}>
      <path d="M6 3.2L10.8 8 6 12.8" />
    </svg>
  ),
  // LOCATIONS
  folder: () => (
    <svg viewBox="0 0 16 16" {...P}>
      <path d="M1.8 4.2a1 1 0 0 1 1-1h3.3l1.5 1.6h5.6a1 1 0 0 1 1 1v6.9a1 1 0 0 1-1 1H2.8a1 1 0 0 1-1-1V4.2z" />
    </svg>
  ),
  copy: () => (
    <svg viewBox="0 0 16 16" {...P}>
      <rect x="5.2" y="5.2" width="8.6" height="8.6" rx="1.4" />
      <path d="M10.8 5.2V3.4a1.2 1.2 0 0 0-1.2-1.2H3.4a1.2 1.2 0 0 0-1.2 1.2v6.2a1.2 1.2 0 0 0 1.2 1.2h1.8" />
    </svg>
  ),
  globe: () => (
    <svg viewBox="0 0 16 16" {...P}>
      <circle cx="8" cy="8" r="6.2" />
      <path d="M1.8 8h12.4M8 1.8c1.8 1.9 2.6 4 2.6 6.2S9.8 12.3 8 14.2M8 1.8C6.2 3.7 5.4 5.8 5.4 8s.8 4.3 2.6 6.2" />
    </svg>
  ),
  pin: () => (
    <svg viewBox="0 0 16 16" {...P}>
      <path d="M8 14.4s4.6-4.3 4.6-7.8a4.6 4.6 0 0 0-9.2 0c0 3.5 4.6 7.8 4.6 7.8z" />
      <circle cx="8" cy="6.6" r="1.6" />
    </svg>
  ),
  fit: () => (
    <svg viewBox="0 0 16 16" {...P}>
      <rect x="2.4" y="3.2" width="11.2" height="9.6" rx="1.2" />
      <path d="M5 8h6M5 8l1.4-1.4M5 8l1.4 1.4M11 8l-1.4-1.4M11 8l-1.4 1.4" />
    </svg>
  ),
};
