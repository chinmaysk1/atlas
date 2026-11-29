# LOCATIONS: where things live on the user's PC (or a link)

Branch `locations` (from `main` bfd1d1f), worktree `~/atlas-loc`. Not pushed, not merged, not deployed; nothing
run against the live server or `%LOCALAPPDATA%\atlas-importer`. The `atlas-open:` handler is NOT registered on
this PC (the overseer does that after review: `node apps/importer/dist/cli.js install-links` after
`pnpm --filter @atlas/importer build`).

## A. Locations on any node
- Data: `nodes.locations jsonb` (migration 0007), `[{id, kind: folder|file|url, value, label}]`, max 20. Part of
  the node row, so revisions, undo (`node_state`), revert and SSE `node` events carry it with no new plumbing.
- Values (`packages/core/src/api/locations.ts`, shared by server and web): drive paths only
  (`C:\...`; `/` → `\`, Explorer's "Copy as path" quotes stripped, trailing `\` dropped), no UNC / `\\?\` /
  relative / `..` / `<>:"|?*` / control chars, ≤ 400 chars. Links: http(s) only, no user:password, ≤ 2000.
  `kind` is guessed when left out (link / file with an extension / folder).
- Contract: `location`, `locationInput` (normalizing transform), `locationPatch`; `node.locations`,
  `worldPlace.locations`, `createNodeInput.locations`, `updateNodeInput.locations` (whole list; ids kept).
- Services: `addLocation` / `updateLocation` / `removeLocation` (node updates underneath, activity lines like
  `added a folder location to “Spotter”`). REST: `POST /nodes/:id/locations`, `PATCH|DELETE
  /nodes/:id/locations/:loc`. Suggestions: `PUT /suggestions/:id/locations` edits a pending create/update's
  locations (SSE `suggestion` op `updated`). Approving an imported project that reuses an existing place adds
  its folder to that place.
- MCP: `get_node` + `get_context` return `locations` and, when empty, `inheritedLocations` (nearest ancestor's).
  `update_node` takes `locations` (replace) or `addLocations` (append, dedupe); bad paths fail the call; a
  propose-scope token's call becomes a suggestion. GUIDE + tool descriptions: set when asked, propose otherwise.
- Web (`apps/web/src/map/ui6/Locations.tsx`): note sheet "Location" section (Add, rows, Copy/Edit/Remove, inline
  form with Folder/File/Link tabs, kind guessed from a paste, plain error messages); district sheets list a
  place's locations (compact: Copy + a pencil that opens the full card); every place ⋯ / label ⋯ / right-click
  menu has "Add location" / "Locations (N)" → a locations card (works for areas and districts with no sheet);
  note ⋯ menu has "Add location". Rows: icon, label or last segment, full path on hover; folder/file rows link
  to `atlas-open:<encodeURIComponent(path)>`, links open in a new tab. Phones / non-Windows: the path is shown
  with Copy, no open link. Store `setLocations` (optimistic, outbox `update_node`, one undo step; remove shows an
  Undo toast). Tray: a suggestion's folder is shown with Edit / Remove before approving.

## B. atlas-open: handler (apps/importer)
- `src/open-link.ts`: `parseOpenUrl` accepts only `atlas-open:` + exactly encodeURIComponent output (raw quotes,
  spaces, `\`, `&`, `%VAR%` refused before decoding), then a strict local drive path check (no UNC/device, no
  `.`/`..`, no `/`, no bad chars, ≤ 400). `reveal`: stat → folder: `explorer.exe "<folder>"`, file:
  `explorer.exe /select,"<file>"`; missing → nothing. Spawned with an argument array, no shell
  (`windowsVerbatimArguments` so Explorer sees the quoting as written; the path can't hold a quote).
- `open-link.vbs` (hidden, window style 0) gets the URL as `%1` and passes it in the `ATLAS_OPEN_URL` environment
  variable, so nothing in the URL is re-parsed or %expanded% on a command line.
- Registry: `HKCU\Software\Classes\atlas-open` (`URL Protocol`, `shell\open\command` =
  `wscript.exe //B //Nologo "<dir>\open-link.vbs" "%1"`). CLI: `install` registers the task + links,
  `uninstall` removes both, `install-links` / `uninstall-links` alone.

## C. Session folders → project locations
- Importer: cursors keep `cwd`; each run sends `{tool, sessionId, cwd, project}` for every session (inside the
  90-day window) to `POST /api/import/sessions` (import scope), once per session (state `sessionsSent`), again if
  it changes. Old cursors without `cwd` get it from the head of their file once (`sessionHead`). `repoFolder`
  maps a folder to its repo root (walking up, never to/above the home folder, which is itself a repo), a linked
  worktree (`.git` file) to its main repo, and `<repo>\.claude\worktrees\x` to `<repo>`.
- Server: `import_sessions` table. `projectFolder()` (core importHomes.ts): home folder, drive roots, dot/tool
  folders (`.lavish`, `.claude`, …), AppData/Temp/scratchpads, system folders → null. Claims return
  `sessions: [{tool, sessionId, folder}]` and give excerpts the folder's name as `project` ('' for home/tool
  chats, so the model classifies them by content; older dot-named projects too).
- Ack: a project candidate's `folder` counts only if it is one of the claimed sessions' folders; else its own
  chat's folder when the names match loosely (beyond-the-backtest ~ Beyond the Backtest). New project →
  `create_node.locations`; existing project without that folder → the status-update suggestion adds it.

## D. Extract prompt
`apps/agent-runner/prompts/extract.md`: projects = things built/done for a purpose (Spotter, Atlas, BTB senior
project, classes, BusyBee, music, the Lexus); not tools/MCP servers/helper scripts (purpose goes to the real
project), not one-day experiments (Kalshi bot); only the user's own to-dos; someday ideas; life areas; no
learnings or decisions; project body 2-4 short lines (what, status, next) + `folder` from its group.

## Tests
- core `locations.test.ts` (values, services, undo/revert, context inheritance, suggestion edit, reuse adds
  folder); contract route count 53.
- server `locations.test.ts` (REST, /sync, MCP get_node/get_context/update_node full + propose, session upload
  scope, claim folders + effective project, ack folder rules, status update adds folder).
- importer `locations.test.ts` (repoFolder, sessions sent once + one-time pass, parseOpenUrl/reveal/explorer
  args, launcher passes the URL by env).
- e2e `locations.spec.ts` (desktop + firefox: place card add folder/link, network path refused, edit, Copy
  (clipboard checked in Chromium), remove + Undo, sheet rows + pencil, ⋯ "Locations (1)", note sheet add
  file/link, edit, remove, note ⋯ "Add location", tray suggestion folder edit + approve; phone (iPhone UA):
  path + Copy, no open link). `ui6.spec` menus now include "Add location". Shots: `ATLAS_LOC_SHOTS=1` →
  `docs/private/locations/` (desktop place card / error / district sheet / note sheet / tray, phone sheet + note).

## Progress / resume point
- [x] A core/REST/MCP, [x] web UI, [x] B handler, [x] C sessions, [x] D prompt, [x] unit tests, lint, typecheck
- [x] e2e locations.spec desktop+firefox+phone; full desktop suite 25/26 → the miss was ui6 menus expecting the
  old list (updated)
- [x] full firefox + gate: 23/24 + gate 1/1; the miss = the known UI6 edge-chip drag flake (ui4-world), passed on its re-run (desktop + firefox), with ui6 menus re-run green on both

## Gaps / later
- Merging nodes does not merge their locations (the kept node keeps its own).
- The runner's inbox fallback (no server claim) has no session folders, so it proposes no folders.
- Until the overseer runs `install-links`, clicking a folder/file row does nothing useful (the browser has no
  handler for atlas-open:); Copy always works.
