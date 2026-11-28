# P2 notes

## Contract changes
Backward compatible only (add, never rename). Newest last.

- Added the browser-safe subpath `@atlas/core/api` (contract + client, zod only). Web code should import from it instead of the `@atlas/core` root, which also pulls in the server-only services, seed and Drizzle schema. Also added `@atlas/core/services` and `@atlas/core/seed`.
- `NewSseEvent` (the type services emit) no longer includes `actor`; the bus fills in `seq`, `at` and `actor`. Not used by the web app.
- `FetchLike` may return `Response | Promise<Response>` (so `app.request` works as a fetch in tests).
- P4-mcp: new routes `GET /tokens`, `POST /tokens {name, scope}` (returns `secret` once), `DELETE /tokens/:id` (revokes), `GET /mcp/setup` (copy-ready snippets). New client methods `listTokens`, `createToken`, `revokeToken`, `mcpSetup`. New types `TokenInfo`, `CreateTokenInput`, `CreateTokenResult`, `McpSetup`.
- P4-mcp: `suggestionOp` gained three variants: `delete_node {id}`, `restore_node {id}`, `unlink {id}` (link id). Existing ops are unchanged. A suggestion tray that does not know them yet should show `title` and `reason` only (the server always fills `title`).
- P4-mcp: new services `tokens`, `assets`, `context`, `ops` on `Services`, and `nodes.purge` (permanent delete of a trashed, non-place subtree).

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
