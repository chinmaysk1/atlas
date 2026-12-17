# P2 notes

## Contract changes
Backward compatible only (add, never rename). Newest last.

- Added the browser-safe subpath `@atlas/core/api` (contract + client, zod only). Web code should import from it instead of the `@atlas/core` root, which also pulls in the server-only services, seed and Drizzle schema. Also added `@atlas/core/services` and `@atlas/core/seed`.
- `NewSseEvent` (the type services emit) no longer includes `actor`; the bus fills in `seq`, `at` and `actor`. Not used by the web app.
- `FetchLike` may return `Response | Promise<Response>` (so `app.request` works as a fetch in tests).
- P4-mcp: new routes `GET /tokens`, `POST /tokens {name, scope}` (returns `secret` once), `DELETE /tokens/:id` (revokes), `GET /mcp/setup` (copy-ready snippets). New client methods `listTokens`, `createToken`, `revokeToken`, `mcpSetup`. New types `TokenInfo`, `CreateTokenInput`, `CreateTokenResult`, `McpSetup`.
- P4-mcp: `suggestionOp` gained three variants: `delete_node {id}`, `restore_node {id}`, `unlink {id}` (link id). Existing ops are unchanged. A suggestion tray that does not know them yet should show `title` and `reason` only (the server always fills `title`).
- P4-mcp: new services `tokens`, `assets`, `context`, `ops` on `Services`, and `nodes.purge` (permanent delete of a trashed, non-place subtree).
- P3: `placeInput` gained `fit` (x/z is a click: the server checks land/flat/free and moves it to the nearest good spot, 409 `no_room` if none) and `high` (automatic placement prefers high ground). Places created without x/z now get a spot from the similarity layout when the baked terrain is present (was: the parent's spot); areas without x/z no longer fail with `needs_position`. New areas default to `growRadiusM` 2800. Places/areas without a scene get a kit piece by their name's words, else a placeholder and a queued `asset_jobs` row (`kit: null` given explicitly means none).
- P3: `moveNodeInput` gained `fit` (same check for a drop on the map).
- P3: `createNodeInput` gained `home {kind: place|area, title, parentId, kit, high}`: make that home first and put the item in it, in one transaction (`parentId` is then ignored).
- P3: `suggestHomeResult` gained `create` (a new home worth making, with breadcrumb, kit and reason, or null) and `createFirst`.
- P3: `worldPlace` gained `placeholder` (no model yet) and `assetUrl` (`/api/assets/<assetId>.glb`, session auth). `/world` `grown` now also lists places whose spot needed new land (any place row with a growth radius).
- P3: new route `GET /api/assets/:id.glb` (session auth; serves a ready custom model from the data dir). Not in the route registry (binary).
- P3: MCP `move_node` gained `userAsked`; moving an area/district/place is a suggestion unless the token is `full` and `userAsked` is true.
- P3: `@atlas/core/placement` now also exports the sea-level math (`sea.ts`, shared with the web engine) and the kit table and categories (`kit.ts`). New server-only module `services/placing.ts`.
- REMINDERS S4: `dueAt` in `createNodeInput` and `updateNodeInput` (so also in suggestions, `/sync` and MCP) takes a time or just a day (`"2026-12-18"`, an all-day due); it is still always returned as an ISO time with `dueAllDay`. New route `GET /push/email` (client `backupEmail()`): the backup email's address, or null.

## P2-api
Branch `p2-api`. Contract first (`packages/core/src/api/`), then schema, services, REST, SSE, sync, seed, tests.

### Routes (32 in the registry: 5 P0 auth routes + 27 new)
`routes` in `contract.ts` is the single list (method, path, auth, csrf, params/query/body/response schemas). The server registers every new route from it, so server and client cannot drift. The test suite runs the typed client with `validate: true`, so every response is parsed against its schema.

Deviations and additions to the brief:
- Added `GET /nodes?parentId=&kinds=&status=&deleted=&limit=&cursor=` (list children, trash).
- Every node/link write returns `activityId` (for the Undo button) and `affected` ids (cascades).
- `GET /nodes/:id?depth=` returns `children` flat, `places` (their place rows), `links`, `refs` (both ends of every link with breadcrumb and map place) and `sources`.
- `GET /world` also returns, per place: `counts`, `subtree` counts and up to 3 `recent` snippets (for the area hover card), plus `landmarks`, `pins`, place-level `links`, `grown` and the SSE `seq` at snapshot time. x/z are authoritative; lat/lon are filled for the P1 seed only.
- SSE event types: `hello`, `node` (created/updated/moved/deleted/restored/merged/reverted, with `affected`), `place`, `link` (created/deleted/restored; a re-pointed link after a merge arrives as `created`: upsert by id), `suggestion`, `activity`, `settings`, `resync`. Every event carries `seq`, `at`, `actor`. `Last-Event-ID` resumes; if the server cannot replay it sends `resync` (refetch). Deleting or restoring a subtree sends one `node` event per row, each with the full `affected` list.
- `client.subscribe()` uses fetch streaming (not `EventSource`): reconnects with backoff, resumes from the last seen id, calls `onOpen({ reconnected })` so the cache can refetch after a drop. Network failures on writes throw `ApiError` with `status 0` / `isNetwork`, which is the signal to queue the op in the outbox.
- `POST /sync` ops (`create_node`, `update_node`, `move_node`, `delete_node`, `restore_node`, `create_link`, `delete_link`) carry a client `opId`; replays return `status: duplicate` with the stored result. Offline creates choose their own node id (`createNode.id`) so later queued ops can refer to it. A failed op reports `status: error` and does not stop the batch; drop it from the outbox (errors are not remembered, so a retry would just fail the same way).
- `createLink` returns `created: false` (HTTP 200) for an identical live link (`related` counts as symmetric).

### Data model (migration `0002_core.sql`)
Tables: nodes (generated `search` tsvector, GIN + trigram indexes), links (unique live (src,dst,kind)), places (world `x`,`z`, address unique forever, scene/kit/scale/grow/label columns, lat/lon nullable), landmarks (extra models such as the stadium and the hillside P; click selects the owner), assets, asset_jobs, suggestions, revisions, activity, sources, settings (one row), tokens, sync_ops. No gazetteer, no real_place. Pin slot lives on the node (`slot`).

### Services (`packages/core/src/services/`)
One transaction per write via `transact`: validate (zod) -> write -> revision -> activity with undo recipe -> events, emitted only after commit (a rollback emits nothing). Services take an actor (`you` for the web).
- Delete is soft and cascades to the subtree with one timestamp; restore brings back exactly that batch (and refuses while the parent is still deleted).
- Undo stores full "before" rows and refuses with 409 `undo_conflict` if any of those rows changed since, so it never clobbers newer edits. Only the last 20 undoable actions (409 `too_old` otherwise).
- Merge moves children, links (self-links and duplicates are dropped), sources and landmarks to `keep`, then trashes the rest. It is undoable.
- Search: stemmed + prefix full-text, trigram on titles, expansion through approved links (`via: link`). `suggest-home` combines the placement similarity with the search index; homes are existing places and districts.
- P2 places: a new place node without coordinates sits at its parent's spot with a fresh stable address. Real similarity placement and growth are P3.

### Seed
On an empty database `main.ts` seeds the areas, districts, Spotter's track and the five landmarks at the `layout.json` positions (`packages/core/src/seed/`). `ATLAS_SEED_FIXTURES=true` (set by `e2e/start-stack.ts`; dev only) adds the P1 fixture places, notes, tasks, links, two pending suggestions and two activity rows. Ids are deterministic (`seedId('spotter')`). Never set the flag on the VM.

### Tests
- `pnpm --filter @atlas/core test`: services (embedded Postgres on port 54331) and the client.
- `pnpm --filter @atlas/server test`: P0 auth plus REST integration (auth, CSRF, the typed client end to end, account, SSE, sync).

### Notes for P2-web
- Import from `@atlas/core/api`. `createClient((u, i) => fetch(u, i), '')`; it reads the CSRF token from `GET /me` by itself.
- Map world data: `WorldPlace` x/z (meters), `WorldLandmark`, `WorldPin` (the note/task node id, with `slot`), `grown` (area ids in order). Item content comes from `GET /nodes/:id?depth=1`.
- Pins for tasks: open ones only (max 8 per place) and the 4 latest notes.

## P2-web
Branch `p2-web` (merged `p2-api` up to 9360e7f). The web app now runs on real data through the typed client (`@atlas/core/api`) and the live event stream. The temporary in-memory fake server and the old fixture store are gone; `fixtures/items.ts` and `layout.json` stay because the layout script and the seed read them.

### How it fits together
- `apps/web/src/map/store.ts`: the data cache. `boot()` loads `GET /world` + settings (falling back to the last copy kept in IndexedDB when offline), then opens the SSE stream (resumes with `Last-Event-ID`, refetches after a drop or `resync`). Items of a place load on demand (`ensureLoaded`: `GET /nodes/:id?depth=1`). Each change that touches the world schedules one debounced `GET /world` so counts, hover snippets, pins and arcs stay exact. Public shape kept: `useStore`, `getState`, plus `placeInfo`/`itemsOf` selectors; writes are `createItem`, `patchItem`, `removeItem`, `restoreItem`, `connectPlaces`, `connectItems`, `removeLink`.
- Every write is optimistic and goes through the **outbox** (`data/outbox.ts`: IndexedDB, then `POST /sync`). Ops carry an `opId`, creates choose their own uuid, edits to one node that haven't gone out yet merge into one op. Offline, ops wait; they go out on the `online` event, on SSE reconnect, or on a timer with backoff. The server's answer replaces the guess; a refused op shows a toast and the node is refetched. Live events for a node with a pending op are skipped (your edit wins).
- Online-only actions (they say so when offline): approve/dismiss suggestions, Undo from Activity, restore a revision, password, devices.
- World engine hooks added in `World.ts` / `pins.ts`: `setPins`, `setLinks`, `setNames`, `highlight` (hover glow without a hover event, for search and tray), pin spot memory (pins keep their spot as others come and go), `Pins.patch` (retitle in place). The engine still starts from lat/lon; `data/frame.ts` converts the API's x/z with the baked frame constants.
- Card (view B): edit in place with autosave 0.7 s after the last keystroke ("Saving…" / "Saved"), Done or Esc saves at once, History list with Restore, Delete with an Undo toast (a queued `restore_node`, so it also works offline), Add note/task drops a pin, Connect creates real links (place chips make a place link, pins make an item link; a small x on an item link removes it).
- Add bar: live results from `GET /search` (local title search when offline), keyboard nav, the active row lights up its place on the map. The last row opens the add card: type chips, best home + 2 alternates + "Somewhere else…", suggested links with reasons (tick to keep), Add. Offline it asks for a home from a list.
- Tray: Suggestions (approve/dismiss, hover lights the place) and Activity (who, what, where, when; Restore on deletes, Undo on the last 20). Badge = pending suggestions.
- Settings are saved on the server (palette, accents, place view; PUT is debounced and retried when back online), plus password change and signed-in devices with Sign out.
- PWA: `public/manifest.webmanifest`, icons (`apps/web/scripts/make-icons.mjs`), `public/sw.js` caches the shell (network first) and `/assets`, `/world`, icons (cache first). It never touches `/api`. CSP needed no change (`worker-src 'self' blob:` already allows it). Registered in production builds only.

### Contract changes
None on the server. Only `packages/core/package.json` exports (conflict resolved in the merge: `./api`, `./services`, `./seed`).

### Gate and screenshots
- `pnpm e2e`: the existing auth flow (desktop, phone) and `e2e/gate.spec.ts` (project `gate`: desktop 1440x900 and phone 390x844 side by side against the production build): add on phone, find on desktop with search, edit on desktop live on the phone and the reverse, History, an add made offline (`context.setOffline`) that syncs on reconnect, delete + Undo toast, delete + Restore from Activity, undo an add from Activity, no page errors.
- `node apps/web/scripts/p2-shots.mjs` (real GPU) writes both sizes to `docs/private/p2/` (gitignored).
- Side stack for this branch: `ATLAS_E2E_PORT=4174 ATLAS_E2E_PG_PORT=54340 ATLAS_E2E_DATA=<dir>`.

### Known gaps
- A place added or removed from elsewhere (not possible from the P2 web UI) needs a reload: the map shows a "Reload" toast.
- The map itself isn't available offline on a first-ever visit (needs one online load; after that the shell, world files and the last world snapshot are kept).
- Pins follow the server's rules (open tasks, latest notes); a done task's pin leaves the scene.
- The side sheet (option A) works on the new store but got no new work (read-only notes there).

### P4 merge and the P4 web pieces (P2-web)
Merged `p4-mcp` at a303715 into `p2-web`.
- Tray: every suggestion shows a plain verb (Add, Edit, Move, Link, Unlink, Merge, Delete, Restore) before who and when, taken from the op; the title and reason come from the server. Approve and dismiss go through the same routes for every op.
- Settings > MCP tokens (`map/Tokens.tsx`): name, scope (Full or Propose, with an info icon), created and last used, Revoke. "New token" takes a name and scope and shows the secret once with Copy and "You won't see this again." "Setup" shows the Claude Code and Codex snippets from `GET /api/mcp/setup` with Copy.
- e2e (`gate.spec.ts`) creates a token, sees it listed (scope, "never used"), opens the setup snippets and revokes it.
- Running the e2e on a dev box: `ATLAS_E2E_GPU=1 pnpm e2e` uses the machine's GPU (about 35 s instead of minutes in software GL). `ATLAS_E2E_PORT`/`PG_PORT`/`DATA` still apply.
