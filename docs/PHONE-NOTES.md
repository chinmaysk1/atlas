# Phone: haptics, bottom sheet, zoom ticks, long-press rows (branch `phone-haptics`)

## 1. Haptics on the iPhone (fix)

What the user's iPhone showed: iOS plays the switch haptic **only when the user's own tap toggles an
`<input type="checkbox" switch>`** (directly or through its `<label>`), even when the switch is hidden
(opacity 0, display none, visibility hidden, clip-path). A switch clicked from code (`label.click()`,
`input.click()`), in a tap handler or not, stays silent. `navigator.vibrate` doesn't exist there.

So every control that should tick now carries its own hidden switch, under the finger:

- `apps/web/src/map/HapticTap.tsx`: `<Tap>` is a `<button>` with a hidden `<label class="hx"><input type="checkbox" switch data-hx></label>` inside, covering the whole tap target (including the 44 px hit areas that some icon buttons get from a pseudo-element). `<Hx />` is the switch alone, for other hosts.
- The tap lands on the label, the label toggles the switch, iOS ticks. The browser then sends a second ("echo") click/input/change to the switch; `haptics.ts` stops it at the window (capture phase) before anything in the app sees it, so **every action runs once**. Stopping propagation doesn't stop the toggle (its default action), so the tick still plays.
- The input is `display:none` (never focused, so a tap on Save/Note/Task doesn't steal focus from a text field or close the keyboard), `tabIndex -1`, `aria-hidden`; the label is `aria-hidden`. The button keeps its role and name; keyboard Enter/Space click the button itself (no label, no switch).
- A click through a label skips the button's own default action, so `<Tap type="submit">` submits its form itself (`requestSubmit`), guarded to one submit per tap.
- A disabled button hides its switch (CSS `:disabled > .hx`).
- Settings → Haptics off: no switch is rendered anywhere (`useHapticsOn`). The Haptics row itself is a real switch while off, so turning haptics on ticks; turning them off doesn't.
- Haptics default **on**, whatever Reduce Motion says (haptics aren't motion).
- `haptic(pattern)` stays for Android (`navigator.vibrate`) and logs every call on `window.__atlasHaptics`. The old programmatic iOS path (a hidden switch clicked from code) is gone: it never worked.
- **Can't tick on iPhone (platform limit, left silent on purpose):** anything code-driven: the press-and-hold pickup of a place or a row, a drop after a drag, a pinch crossing a zoom level, store events (task done, item added) that don't come from a tap on a control. Android vibrates for all of them.

### Controls with a hidden switch (please check the tick on the iPhone)

| Where | Controls |
|---|---|
| Place sheet | task checkbox, ⋯ (and Move on desktop), + Add, Show/Hide done, row edit ✓ / ✕, row pencil / trash (desktop) |
| Add box (sheet) | Note / Task, Cancel, Save |
| Quick add (tap on the map) | Note / Task, Cancel, Save / Make place / Make area |
| Note sheet | Back, ⋯, task checkbox (Open/Done), the All-day switch, Alert and Second Alert and their menu items, Custom's Cancel / Done, Remove due date, "Turn on" notifications, Done (while editing), Connect…, History Show/Hide, the bottom sheet's grabber (tap: bigger/smaller) |
| Menus | every ⋯ menu item, delete confirm Cancel / Delete, rename Save |
| Every ✕ | all `CloseX` buttons (close note on desktop, cancel move, close search, clear search, close AI mode, hint dismiss…) |
| Suggestions tray | tray button, Suggestions / Activity tabs, Approve, Dismiss |
| To do list | To do button, By date / By place, a row's checkbox, title and calendar button, Show/Hide done, ✕; the due box's Done and Open/Done |
| Undo bar | Undo, Redo |
| Search | AI mode sparkle toggle, add-a-thought Cancel / Add |
| AI mode | Send, Stop |
| Map | Zoom +, Zoom −, compass |
| Settings | gear button, Theme (Light/Dark/System), Island style swatches, accent dots, the Haptics switch (turning it on), the Notifications switches and buttons |

Not given a switch (on purpose): the date and time buttons (the tap has to land on the system's own field) and the Custom wheels (a scroll can't tick), the row itself (a tap opens it; its hold is the long press), the note body (`.ns-read` holds rendered markdown with links), search result rows.

Things to watch on the device (can't be checked in Chromium emulation): a control that unmounts itself on tap (Cancel, Done, Back, menu items) still ticks (the switch is toggled before React re-renders, and iOS ticks on the toggle); a label inside a `<button>` gets the tap (it does in Chromium: the hit target is the label).

## 2. Bottom-sheet note view (phone only)

`apps/web/src/map/BottomSheet.ts` (`useBottomSheet`), used by `NoteSheet.tsx` when `phone`.

- Rest heights: **peek** (grabber + title + meta + one line of the body), **half** (50 % of the screen), **full** (up to just under the search row, back chip and tray button, which stay usable).
- Drag the grabber or the header (pointer events, `touch-action: none`); below full a drag on the content moves the sheet too (touch events, so the content can scroll at full and a pull down from its top hands over to the sheet). Release: the rest height nearest the momentum-projected height (velocity × 0.16 s); a swipe down from peek (or dragged well below it) closes. Past full it rubber-bands.
- 60 fps: only the sheet's `transform` changes while dragging (CSS transition for the snap); the bottom HUD (zoom, settings, undo) rides on the sheet's top edge with the `translate` property and fades out above half. iPhone e2e (Chromium emulation, GPU): drag frame time mean 16.7 ms, p95 16.8 ms.
- The map stays live above the sheet: in-map sheets lay themselves out above its top edge (`sheetTop()`), the HUD rects they avoid follow the HUD (`hudLift()`), and the note no longer closes when its place leaves the screen.
- Editing: focusing the title or the body goes to full (and back to the earlier height after); the sheet sits on the keyboard (`--kb` from `visualViewport`). Safe areas: content padding uses `env(safe-area-inset-bottom)`, peek includes it.
- The grabber is a real button (tap: half → full → half; peek → half) with an accessible name.
- Desktop keeps its note sheet beside the place sheet.

Screens: `docs/screens/phone-sheet-peek.png`, `phone-sheet-half.png`, `phone-sheet-full.png`.

## 3. Haptic tick at each zoom level

`levelTicker()` (haptics.ts) on the world's `zoomLevel` event: `haptic('select')` whenever the level changes (island ↔ district ↔ place; the first level heard is the start). Android vibrates; on iPhone a pinch can't tick (accepted). The +/- buttons tick on iPhone through their own hidden switches.

## 4. Long-press a row: reorder or link

`Sheets.tsx` (row handlers), `drag/reorder.ts` (pure: `gapAt`, `reorderSort`, `edgeScroll`), `drag/linkDrag.tsx` (`reorderTarget`, ghost).

- Phone: hold a row still for 350 ms: it lifts (scale + shadow; a ghost with its title follows the finger). Moving more than 8 px first cancels it, so a swipe still scrolls the list or pans the map, and a tap still opens the row. The hold is watched from the window (capture), because the map may be following that finger (a sheet that can't scroll pans the map); on lift the map lets go of it (`claimTouch` in gestures.ts) and nothing scrolls until the drop.
- Over its own sheet: a line shows where it lands (before/after the rows under the finger); near the list's top or bottom edge the list scrolls by itself. Over the middle of another row (any sheet), a sheet's name, a place label or an edge chip: link, as with the desktop mouse drag (`dropTarget`, `LinkDragLayer`).
- The order is saved in the node's `sort` (contract: `updateNodeInput.sort`; the server stores it): a sheet lists open items by `sort`, highest first, done tasks stay at the bottom/hidden as before. New items get the top sort (sent with `create_node` when the place's items are loaded, so a later reorder agrees with the server). A reorder is one undo step.
- Desktop: the mouse drag that links now also reorders when it ends over its own list (same targets).

Screen: `docs/screens/phone-row-lifted.png`.

## Tests

- Unit: `haptics.test.ts` (default on, level ticker, echo detection), `BottomSheet.test.ts` (rest heights, momentum snapping, close, rubber band), `drag/reorder.test.ts` (gap, new sort, edge scroll).
- e2e `e2e/haptics-iphone.spec.ts` (desktop + iphone projects): every listed control has the hidden switch inside its tap target and a tap at its middle lands on it; toggles (settings, tray, AI mode) open once per tap/click and the switch toggles once; one zoom tap = one zoom step; Save adds once, undo goes back one step; Note/Task keep the text field focused; keyboard Enter uses no switch; no stray checkboxes in the accessibility tree; Haptics off removes every switch (also after a reload) and on brings them back; zoom-level ticks; desktop mouse reorder (saved across a reload). iPhone only: bottom sheet half → full → peek → closed, map pans above it, HUD rides and comes back, frame times; editing goes full and Done comes back; long press lifts, reorders (saved across a reload), links, a swipe doesn't lift, a tap still opens.
- Existing e2e selectors that said `input` inside a box that now holds a hidden switch use `input:not([data-hx])`. The new spec deletes every item it adds (titles contain `hxe2e`) so later specs find their sheets as before.
- Behaviour change to know: sheets list items by `sort` (newest created first, then the user's order) instead of "most recently edited first". The seed fixtures come out in a different order, so `ui4-world.spec.ts` scrolls "Voice callout test" into its list's view first.

### Results (2026-12-05, `ATLAS_E2E_GPU=1`)

- lint clean, typecheck clean, web unit tests 53/53.
- Full `--project=iphone --project=desktop`: 58 passed, 19 skipped, 2 failed in the last full run; both fixed and re-run green (`ui4-world` row scrolled out of view by the new order; one hit-test in the new spec that a HUD button covered). The five that fail on main (free-placement:70, ui4-panels:103, ui6:75, ui6b:89, iphone:495) passed here. `ui4-world.spec.ts:148` (place drag) failed once when run right after the new spec on a fresh stack (its drop point fell under a sheet) and passed on re-run: layout-dependent, not new.
- Frame times (iphone emulation, GPU): bottom sheet drag mean 16.7 / p95 16.8 ms; lifted row drag 16.7 / 16.8 ms.
