// Haptic taps on iPhone (see haptics.ts for why): every tappable control that should tick carries a hidden
// <input type="checkbox" switch> inside a <label> that covers its whole tap target. The finger's own tap
// lands on the label, the label toggles the switch, iOS plays the switch tick.
//
//   <Tap ...>…</Tap>   a <button> with the hidden switch inside (use it like <button>)
//   <Hx />             just the hidden switch, for a host that isn't a <button> (give the host class "hx-host")
//
// What stays the same: the button keeps its role, name and focus (the label is aria-hidden, the switch is
// display:none, so it is never focused, never read, never in the tab order); keyboard Enter/Space click the
// button itself (no label involved); each tap runs the action once (the browser's second click to the
// switch is stopped in haptics.ts). A submit button still submits (a click through a label skips the
// button's own default action, so <Tap type="submit"> submits its form itself). With Haptics off in Settings
// no switch is rendered, and a disabled button hides it (CSS).
import type { ButtonHTMLAttributes, MouseEvent as RME, Ref } from 'react';
import { isHapticEcho, useHapticsOn } from '../haptics';

/** `switch` isn't in React's attribute list: pass it as a plain attribute. */
const SWITCH = { switch: '' } as Record<string, string>;

/** The hidden switch. Put it LAST inside a positioned host (class "hx-host"); it covers the host's box. */
export function Hx() {
  const on = useHapticsOn();
  if (!on) return null;
  return (
    <label className="hx" aria-hidden="true" data-haptic="">
      <input type="checkbox" {...SWITCH} data-hx="" tabIndex={-1} aria-hidden="true" />
    </label>
  );
}

export type TapProps = ButtonHTMLAttributes<HTMLButtonElement> & { ref?: Ref<HTMLButtonElement> };

/** A <button> whose tap ticks on iPhone. Same props as <button>. */
export function Tap({ className, children, onClick, ref, ...rest }: TapProps) {
  const click = (e: RME<HTMLButtonElement>) => {
    if (isHapticEcho(e.nativeEvent)) return;
    onClick?.(e);
    // a click through the label skips the button's own default action: submit the form here instead
    if (rest.type === 'submit' && !e.defaultPrevented && (e.target as Element).closest?.('.hx')) {
      const b = e.currentTarget, form = b.form;
      if (!form) return;
      // one submit per tap, even if a browser also ran the button's own default action
      let n = 0;
      const once = (ev: Event) => {
        if (++n === 1) return;
        ev.preventDefault();
        ev.stopImmediatePropagation();
      };
      form.addEventListener('submit', once, true);
      setTimeout(() => form.removeEventListener('submit', once, true), 0);
      form.requestSubmit(b);
    }
  };
  return (
    <button ref={ref} {...rest} className={className ? `${className} hx-host` : 'hx-host'} onClick={click}>
      {children}
      <Hx />
    </button>
  );
}
