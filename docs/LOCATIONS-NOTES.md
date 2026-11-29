# LOCATIONS: where things live on the user's PC (or a link)

Branch `locations` (from `main` bfd1d1f), worktree `~/atlas-loc`. Not pushed, not merged, not deployed; nothing
run against the live server or `%LOCALAPPDATA%\atlas-importer`. The `atlas-open:` handler is NOT registered on
this PC (the overseer does that after review).

## A. Locations on any node
- Data: `nodes.locations jsonb` (migration 0007), `[{id, kind: folder|file|url, value, label}]`, max 20. Part of
  the node row, so revisions, undo (`node_state`), revert and SSE `node` events carry it with no new plumbing.
- Values (`packages/core/src/api/locations.ts`, shared by server, web and importer): drive paths only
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
  `update_node` takes `locations` (replace) or `addLocations` (append); bad paths fail the call. GUIDE and tool
  descriptions explain set-when-asked / propose-otherwise.

## Progress / resume point
- [x] core: migration, contract, services, REST, suggestion edit, context; unit tests (core locations.test.ts)
- [x] MCP: get_node/get_context/update_node + descriptions
- [ ] MCP contract tests (server)
- [ ] web UI (note sheet, district sheet, place menu, tray suggestion folder)
- [ ] B. atlas-open handler (importer) + unit tests
- [ ] C. importer session metadata, server import_sessions, claim sessions, extract folder
- [ ] D. extract prompt
- [ ] e2e + shots
