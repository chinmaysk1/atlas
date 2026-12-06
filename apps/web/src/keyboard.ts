// iPhone keyboard: when a text field is focused, iOS pans the visible area down over the page so the field
// isn't under the keyboard (visualViewport.offsetTop > 0, and the document scrolls). In the home-screen app
// the page itself also shrinks to the room above the keyboard and Atlas lays its boxes out inside that room,
// so the pan is never needed: it only pushes the top of the screen (and the box being typed in) out of view.
// Undo it as soon as it happens. The layout code still respects any pan that remains (scene.tsx safeRect).
export function keepUnpanned(win: Window = window) {
  const vv = win.visualViewport;
  if (!vv) return () => {};
  let raf = 0;
  const reset = () => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      const cur = win.visualViewport ?? vv; // read fresh each time
      if (cur.offsetTop > 0 || win.scrollY > 0) win.scrollTo(0, 0);
    });
  };
  vv.addEventListener('scroll', reset);
  vv.addEventListener('resize', reset);
  win.addEventListener('scroll', reset);
  win.addEventListener('focusin', reset);
  return () => {
    vv.removeEventListener('scroll', reset);
    vv.removeEventListener('resize', reset);
    win.removeEventListener('scroll', reset);
    win.removeEventListener('focusin', reset);
  };
}

if (typeof window !== 'undefined' && (matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window)) keepUnpanned();
