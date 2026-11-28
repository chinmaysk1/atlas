# P2 Core loop: brief (overseer, 2026-11-27)

P1 was approved on 2026-11-27, with place view **B: in-map cards** (PLAN §1a). P2 turns the approved look into a working app on real data. Read PLAN.md §1a (overrides), §2 (views 4, 6–9, 11, 12), §3, §4, §9 and §10, plus `docs/P1-WORLD-NOTES.md` and `docs/P1-UI-NOTES.md`.

**Gate (PLAN §10).** Production build behind the real server, signed in, with two browser contexts: desktop 1440×900 and phone 390×844.
1. Add a thought on the phone.
2. Find it with search on desktop.
3. Edit it on desktop. The edit appears live on the phone (SSE), and the reverse also works.
4. An add made offline (`context.setOffline(true)`) syncs after reconnecting.
5. Delete → restore works, and undo works.
6. There are no page errors.

P2 is split into two agents that run in parallel, joined by a contract.

## Shared contract (P2-api writes it FIRST and commits it as "P2 contract")
`packages/core/src/api/`:
- `contract.ts`: zod schemas plus inferred TS types for Node, Link, Place, Revision, Activity, Suggestion, Settings, WorldData, SearchResult, HomeSuggestion and the SSE event union. It also lists every route (method, path, request and response schemas).
- `client.ts`: `createClient(fetchImpl, base)`, a typed client for every route plus an SSE subscribe helper. The web app uses only this client.

Routes. All sit under `/api` and use the existing session auth and CSRF:
- **World:** `GET /world` returns what the World engine needs: areas, districts and places with world x/z, address, kit/landmark asset, grown set, pins (open tasks + recent notes per place) and counts. This replaces `apps/web/src/fixtures` `world`.
- **Nodes:**
  - `GET /nodes/:id?depth=1`, `POST /nodes`, `PATCH /nodes/:id`
  - `POST /nodes/:id/move`, `DELETE /nodes/:id` (soft), `POST /nodes/:id/restore`, `POST /nodes/merge`
  - `GET /nodes/:id/revisions`, `POST /nodes/:id/revisions/:rev/restore`
- **Links:** `POST /links`, `DELETE /links/:id`. Kinds are related | supports | part_of | blocks | mentions. Note↔task links inside a place are ordinary links.
- **Search and placement:**
  - `GET /search?q=&types=&under=&limit=`: Postgres FTS + trigram + approved-link expansion. Mixed results with breadcrumbs.
  - `POST /suggest-home {text, kind}`: best home + 2 alternates + ≤3 links, each with a reason. Uses `packages/core/src/placement` similarity. In P2 the homes are existing places and districts only; brand-new places with growth come in P3.
- **Activity:** `GET /activity?since=`, `POST /activity/:id/undo` (the last 20 actions).
- **Suggestions:** `GET /suggestions?state=`, `POST /suggestions/:id/approve`, `POST /suggestions/:id/dismiss`.
- **Settings:** `GET /settings`, `PUT /settings` (palette, primary/secondary accents, placeView).
- **Account:** `POST /account/password`, `GET /sessions`, `DELETE /sessions/:id` (signed-in devices).
- **Live and offline:**
  - `GET /events`: SSE with node, link, place, suggestion, activity and settings changes. Each event carries the full changed row.
  - `POST /sync`: an offline outbox batch. Each op carries a client op id, and replays are idempotent.

## Agent P2-api (Sonnet high). `~/atlas`, branch `p2-api` from `main`
- **Drizzle schema + SQL migrations (PLAN §4).** Tables: nodes, links, places, assets, asset_jobs, suggestions, revisions, activity, sources, settings and tokens. Keep users, sessions and auth_throttle as they are.
  - Island change: places store world `x`, `z` (meters, the same frame as `fixtures/layout.json`) plus a stable `address`. lat/lon stay nullable.
  - Drop `gazetteer` and `real_place` (§1a).
  - Add `pg_trgm` and a generated tsvector.
- **Services in `packages/core/src/services/`.** Every write runs in ONE transaction: zod validate → write → revision snapshot → activity row with `undo_json` → emit an event through an injected emitter. REST (and MCP in P4) only call services.
  - Actor is `you` for the web, later token names.
  - Undo for the last 20 actions; restore for soft deletes.
  - `merge(keep, merge[])` moves children, links and sources, then soft-deletes the rest.
- **REST in `apps/server`**, using Hono routes in their own files. SSE fan-out comes from the service emitter.
- **Seed.**
  - On an empty database, create the locked areas, districts and landmark places at the positions in `layout.json`: Projects/ring campus/Tech district/Spotter track, Academics/Cal Poly/stadium/P, Personal/market hall.
  - The P1 fixture notes, tasks and links are a DEV/E2E-only seed, behind a flag. Production gets only the areas and landmarks.
- **Tests (Vitest, embedded Postgres as in P0).** Cover every service, including transaction rollback, undo, restore, merge, search ranking, suggest-home and sync idempotency, plus REST integration (auth + CSRF required on writes).
- Then add a short "P2-api" section to `docs/P2-NOTES.md`.

## Agent P2-web (Sonnet high). `~/atlas-p2-web`, branch `p2-web` (starts from `main` + the "P2 contract" commit)
- **Data source.**
  - Replace the fixture store (`map/store.ts`) with a cache fed by the typed client + SSE. Keep the store's public shape, so the components change little.
  - Get world data from `GET /world`.
  - Until the p2-api routes exist, use a small adapter that implements the client interface over the old fixtures. Then merge `p2-api` and delete the adapter.
- **In-map card (view B) on real data.**
  - Edit in place (light markdown), autosave (debounced, with a saved/saving hint), and a small History list with restore.
  - Add a note/task from the card; it drops a pin.
  - Connect creates real links.
  - Delete with undo.
  - Phone: the docked card.
- **Add bar (view 6).**
  - Type to get live results (search API). The last row is "Add '<text>'".
  - That opens a card with type chips, suggested home + 2 alternates, and suggested links with reasons. Add drops the pin at its home.
- **Search results (view 9).** Mixed places/notes/tasks with breadcrumbs. Hover highlights on the map. Full keyboard nav.
- **Tray (views 7, 11).** Suggestions (approve/dismiss, with a hover preview on the map) and Activity (who/what/where/when, restore on deletes, undo). Badge count.
- **Settings (view 12).**
  - Palette + accents, saved on the server.
  - Password change.
  - Signed-in devices with Sign out.
  - Place view.
  - MCP tokens and import status come in P4/P6, so no placeholder UI for them now.
- **PWA.**
  - Manifest, icons, and a service worker that caches the app shell + world assets and NEVER `/api`.
  - An IndexedDB outbox, so adds and edits made offline sync via `POST /sync` on reconnect.
  - Check the CSP in the production build.
- **Gate e2e** (above) in `e2e/`, plus screenshots at both sizes into `docs/private/p2/`.
- UI rules: keep the approved P1 look and sizes. Flat, airy, plain words, brief text, info icons for anything long.
- Then add a short "P2-web" section to `docs/P2-NOTES.md`.

## Rules for both
- Commit in small steps on your branch with the repo-local Gmail identity. NO co-author or session trailers. Don't push: the overseer pushes after a secret scan.
- Public repo: never commit IPs, hosts, secrets or anything from `docs/private/`.
- Don't touch the VM.
- `pnpm lint`, `pnpm -r typecheck`, the tests and `pnpm e2e` must pass before you report. Verify the PRODUCTION build behind the real server, not only Vite.
- Running two e2e stacks at once: P2-web uses `ATLAS_E2E_PORT=4174`, `ATLAS_E2E_PG_PORT` and `ATLAS_E2E_DATA` (see `docs/P1-UI-NOTES.md`).
- If a usage limit hits, commit what works first and note the resume point in `docs/P2-NOTES.md`.
- Final report ≤ 200 words.
