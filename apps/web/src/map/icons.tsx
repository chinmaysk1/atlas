// Small line icons, drawn to sit on a 16 px grid.
const P = { fill: 'none', stroke: 'currentColor', strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

export const Icon = {
  search: () => (
    <svg viewBox="0 0 16 16" {...P} strokeWidth={1.7}>
      <circle cx="7" cy="7" r="5.2" />
      <path d="M11 11l3.6 3.6" />
    </svg>
  ),
  plus: () => (
    <svg viewBox="0 0 12 12" {...P} strokeWidth={1.6}>
      <path d="M6 1v10M1 6h10" />
    </svg>
  ),
  minus: () => (
    <svg viewBox="0 0 12 12" {...P} strokeWidth={1.6}>
      <path d="M1 6h10" />
    </svg>
  ),
  x: () => (
    <svg viewBox="0 0 10 10" {...P} strokeWidth={1.8}>
      <path d="M1.5 1.5l7 7M8.5 1.5l-7 7" />
    </svg>
  ),
  chev: () => (
    <svg className="chev" viewBox="0 0 7 12" {...P} strokeWidth={1.6}>
      <path d="M1 1l5 5-5 5" />
    </svg>
  ),
  back: () => (
    <svg viewBox="0 0 7 12" {...P} strokeWidth={1.8}>
      <path d="M6 1L1 6l5 5" />
    </svg>
  ),
  check: () => (
    <svg viewBox="0 0 10 10" {...P} strokeWidth={1.8}>
      <path d="M2 5.2l2 2 4-4.4" />
    </svg>
  ),
  pin: () => (
    <svg viewBox="0 0 16 16" {...P} strokeWidth={1.5}>
      <path d="M8 14.6s4.6-4.2 4.6-8.1a4.6 4.6 0 0 0-9.2 0c0 3.9 4.6 8.1 4.6 8.1z" />
      <circle cx="8" cy="6.5" r="1.7" />
    </svg>
  ),
  note: () => (
    <svg viewBox="0 0 16 16" {...P} strokeWidth={1.5}>
      <path d="M4 1.8h5.2l3.3 3.3v9.1H4z" />
      <path d="M9 2v3.3h3.3M6.3 8.4h3.9M6.3 11h3.9" />
    </svg>
  ),
  task: () => (
    <svg viewBox="0 0 16 16" {...P} strokeWidth={1.6}>
      <circle cx="8" cy="8" r="6.1" />
      <path d="M5.4 8.2l1.8 1.8 3.5-3.7" />
    </svg>
  ),
  add: () => (
    <svg viewBox="0 0 16 16" {...P} strokeWidth={1.7}>
      <path d="M8 3.6v8.8M3.6 8h8.8" />
    </svg>
  ),
  tray: () => (
    <svg viewBox="0 0 20 20" {...P} strokeWidth={1.5}>
      <path d="M3 11.4l2.1-6c.2-.5.6-.8 1.1-.8h7.6c.5 0 .9.3 1.1.8l2.1 6V15c0 .6-.4 1-1 1H4c-.6 0-1-.4-1-1z" />
      <path d="M3 11.4h3.9l1 1.9h4.2l1-1.9H17" />
    </svg>
  ),
  /** REMINDERS S5: the To do button. */
  list: () => (
    <svg viewBox="0 0 20 20" {...P} strokeWidth={1.5}>
      <path d="M3.4 5.6l1.4 1.4 2.5-2.7M3.4 10.6l1.4 1.4 2.5-2.7M10 5.7h6.6M10 10.7h6.6M10 15.7h6.6" />
      <circle cx="5.3" cy="15.6" r="1.8" />
    </svg>
  ),
  /** A To do row's due date button (with a date). */
  cal: () => (
    <svg viewBox="0 0 16 16" {...P} strokeWidth={1.5}>
      <rect x="2.3" y="3.2" width="11.4" height="10.5" rx="2" />
      <path d="M2.3 6.6h11.4M5.4 1.8v2.6M10.6 1.8v2.6" />
    </svg>
  ),
  /** ...and without one: add a due date. */
  calPlus: () => (
    <svg viewBox="0 0 16 16" {...P} strokeWidth={1.5}>
      <rect x="2.3" y="3.2" width="11.4" height="10.5" rx="2" />
      <path d="M2.3 6.6h11.4M5.4 1.8v2.6M10.6 1.8v2.6M8 8.4v3.6M6.2 10.2h3.6" />
    </svg>
  ),
  gear: () => (
    <svg viewBox="0 0 20 20" {...P} strokeWidth={1.45}>
      <path d="M8.6 2.6h2.8l.4 2a5.6 5.6 0 0 1 1.5.9l1.9-.7 1.4 2.4-1.5 1.3a5.6 5.6 0 0 1 0 1.8l1.5 1.3-1.4 2.4-1.9-.7a5.6 5.6 0 0 1-1.5.9l-.4 2H8.6l-.4-2a5.6 5.6 0 0 1-1.5-.9l-1.9.7-1.4-2.4 1.5-1.3a5.6 5.6 0 0 1 0-1.8L3.4 7.2l1.4-2.4 1.9.7a5.6 5.6 0 0 1 1.5-.9z" />
      <circle cx="10" cy="10" r="2.3" />
    </svg>
  ),
  compass: () => (
    <svg viewBox="0 0 20 20">
      <path d="M10 2.5l3 7.5h-6z" fill="#ff3b30" />
      <path d="M10 17.5l3-7.5h-6z" fill="#aeaeb2" />
    </svg>
  ),
  link: () => (
    <svg viewBox="0 0 16 16" {...P} strokeWidth={1.6}>
      <path d="M6.9 9.1a2.9 2.9 0 0 0 4.1 0l2.2-2.2a2.9 2.9 0 0 0-4.1-4.1l-.9.9" />
      <path d="M9.1 6.9a2.9 2.9 0 0 0-4.1 0L2.8 9.1a2.9 2.9 0 0 0 4.1 4.1l.9-.9" />
    </svg>
  ),
  move: () => (
    <svg viewBox="0 0 16 16" {...P} strokeWidth={1.6}>
      <path d="M8 1.8v12.4M1.8 8h12.4M8 1.8 6.2 3.6M8 1.8l1.8 1.8M8 14.2l-1.8-1.8M8 14.2l1.8-1.8M1.8 8l1.8-1.8M1.8 8l1.8 1.8M14.2 8l-1.8-1.8M14.2 8l-1.8 1.8" />
    </svg>
  ),
  info: () => (
    <svg viewBox="0 0 16 16" {...P} strokeWidth={1.4}>
      <circle cx="8" cy="8" r="6.2" />
      <path d="M8 7.3v3.9" />
      <circle cx="8" cy="5" r=".4" fill="currentColor" />
    </svg>
  ),
  trash: () => (
    <svg viewBox="0 0 16 16" {...P} strokeWidth={1.5}>
      <path d="M2.8 4.2h10.4M6.2 4.2V2.8h3.6v1.4M4.2 4.2l.6 8.6c0 .5.4.9.9.9h4.6c.5 0 .9-.4.9-.9l.6-8.6M6.7 7v4M9.3 7v4" />
    </svg>
  ),
  history: () => (
    <svg viewBox="0 0 16 16" {...P} strokeWidth={1.5}>
      <path d="M2.4 8a5.6 5.6 0 1 0 1.7-4M2.2 2.6v2.9h2.9M8 4.9V8l2.2 1.4" />
    </svg>
  ),
  undo: () => (
    <svg viewBox="0 0 16 16" {...P} strokeWidth={1.5}>
      <path d="M3 6.2h6.4a3.4 3.4 0 0 1 0 6.8H5.6M5.6 3.4L3 6.2l2.6 2.8" />
    </svg>
  ),
};
