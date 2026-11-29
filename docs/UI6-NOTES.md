# UI6-api notes

Branch `ui6-api` (from `main`). Brief: `docs/UI6-BRIEF.md` section B. The web side (`ui6-web`) has its own copy of this file.

## Resume point
**All of section B is built and committed; the suite is green (see Tests).** Nothing is left for UI6-api except fixes the overseer or the web side asks for. Not pushed, not deployed. For web: the contract below has not changed since the "UI6 contract" commit.

## API (the contract web builds against)
All of it is in `packages/core/src/api/contract.ts` / `client.ts` (import from `@atlas/core/api`). Additive only; if I must change it later it gets its own commit with "contract" in the message and a line under "Contract changes" below.

### Types
- `Attachment` = `{ id, nodeId, filename, mime, size, sha256, kind, textStatus, describeStatus, pageCount, description, url, createdBy, createdAt, deletedAt }`.
  - `kind`: `image | video | audio | pdf | document | text | other`. Inline viewers for `image`, `video`, `audio`, `pdf`; the rest download.
  - `textStatus` / `describeStatus`: `none | pending | done | failed`. `pending` = a background job is on it (show a small "reading..." state; it flips by SSE).
  - `description`: short agent-written text (images, videos, scanned PDFs) once `describeStatus` is `done`. `pageCount`: PDFs, once the text pass ran.
  - `url` = `/api/attachments/<id>/file` (see Files). Never a storage path.
- `Node.summary?: string | null` (projects/areas/districts/places; shown nowhere yet, available for the sheet). `UpdateNodeInput.summary` edits it.
- `SearchResult.hit?: 'node' | 'attachment'` and `SearchResult.attachment?: { id, filename, mime, page } | null`. For an attachment hit, `id/kind/title/breadcrumb/placeId` are those of the NODE the file hangs on (open that node's sheet), `snippet` is the matching text, and `attachment.page` is the 1-based PDF page (null: no page). The same node can appear twice (once as itself, once per matching file). `GET /search?attachments=0` leaves attachment hits out.
- `NodeDetail.attachments?: Attachment[]` (live attachments of that node, newest first) and `NodeDetail.attachmentCounts?: Record<childId, number>` (children that have at least one; for a paperclip on sheet rows). Both come with `GET /nodes/:id`, so the note sheet needs no extra request.
- `StorageInfo = { bytes, files, warnBytes, warn }`; `GET /api/health` now also returns `storage` (so does `client.storage()`). `warn` is true over 5 GB.
- SSE: new event `{ type: 'attachment', op: 'created'|'updated'|'deleted'|'restored'|'purged', attachment }`. `updated` fires when text extraction or a description finishes (status fields change), so the sheet can drop its "reading..." state.
- Constants: `ATTACHMENT_MAX_BYTES` (25 MB), `ATTACHMENT_MAX_VIDEO_BYTES` (200 MB), `ATTACHMENT_STORAGE_WARN_BYTES` (5 GB), `attachmentLimitFor(mime)`.

### Client methods (`createClient(...)`)
- `listAttachments(nodeId, { deleted? })`
- `uploadAttachment(nodeId, file: Blob|File, { onProgress?, signal?, filename? }) -> { attachment, created, activityId }`: multipart, one file per call. Refuses client-side over the limit with `ApiError(413, 'too_large')` with a plain message. `onProgress(0..1)` uses XMLHttpRequest in the browser (fetch cannot report upload progress); without it, fetch is used. `created: false` = this node already had the same bytes (nothing was added; the existing one is returned).
- `getAttachment(id)`, `deleteAttachment(id)` / `restoreAttachment(id)` (both `-> { attachment, activityId }`; Undo = restore, or `undo(activityId)`), `purgeAttachment(id)` (trashed ones only, removes the file).
- `attachmentUrl(id, { download? })`.
- `search(q, { attachments?: boolean })`, `searchMisses(limit?)`, `storage()`.

### Routes (all session + CSRF on writes)
| Route | |
|---|---|
| `GET /nodes/:id/attachments?deleted=` | list |
| `POST /nodes/:id/attachments` | multipart, one `file` part. 201 new / 200 duplicate. 413 `too_large`, 400 `no_file`, 404 node gone |
| `GET /attachments/:id` | one |
| `DELETE /attachments/:id` | soft delete (activity row with Undo, SSE `deleted`) |
| `POST /attachments/:id/restore` | undelete (SSE `restored`) |
| `POST /attachments/:id/purge` | permanent; only if trashed |
| `GET /attachments/:id/file[?download=1]` | the bytes. Not in the registry (binary). Supports `Range` (206) for video; `Content-Disposition: inline` for image/video/audio/pdf/text, `attachment` for the rest or with `?download=1`. Same-origin session cookie, so `<img src>`, `<video src>`, `<iframe src>` work |
| `GET /search/misses?limit=` | zero-result searches (query, actor, at) |

### Errors the UI should word plainly
`too_large` (413): "Over 25 MB (200 MB for video)". `no_file` (400). `not_found` (404, node or attachment gone). `not_deleted` (409, purge of a live one).

### CSP
The server CSP now also allows `blob:` in `media-src`, `frame-src 'self' blob:` and `object-src 'self'` so PDFs/videos show inline. Files are sent with `X-Content-Type-Options: nosniff`; HTML is never served inline.

## Contract changes
(none yet)

## Server (built)
- **Migration** `0004_ui6_attachments.sql`: `attachments` (metadata, `storage_path` = `files/<id>`, `text_status`, `describe_status`, `page_count`, `description`, soft delete), `attachment_chunks` (ordinal, page, `source` text|describe, generated `search` tsvector + GIN), `nodes.summary` + `summary_at`, `search_misses`. Trigram index on `attachments.filename`.
- **Files** live at `<DATA_DIR>/files/<uuid>` (no extension). Upload is streamed: busboy parses the request body stream, a byte counter + sha256 sit between it and the file (`<id>.part`, renamed when complete). Limits are enforced while streaming (413 `too_large`, partial file removed), plus an early check on `Content-Length`. A 150 MB upload over a real socket is a test (`attachments.test.ts`). Measured on the server process alone (standalone script): a 150 MB upload peaks about 73 MB above baseline RSS, so it is not buffered (a plain "read the body and drop it" Hono route peaks at about 80 MB: that is the framework's own chunk churn).
- **Dedupe per node**: same sha256 on the same node returns the existing attachment (`created: false`, HTTP 200) and the new bytes are deleted. The same file on another node is a second attachment (two file copies).
- **Download** `GET /api/attachments/:id/file`: ETag, `If-None-Match` 304, `Range` (206 / 416), `Cache-Control: private, max-age=3600`. HTML/XML always `application/octet-stream` + `attachment`; SVG gets a sandbox CSP; text is served `text/plain`. These responses skip the app-wide secure-headers middleware so they can send `X-Frame-Options: SAMEORIGIN` (the PDF frame is same-origin); the page CSP now has `media-src 'self' blob:`, `frame-src 'self' blob:`, `object-src 'self'`.
- **Activity / Undo**: `attach`, `detach` (delete), `reattach` (restore), `purge` rows. Undo recipes `attachment_state` / `attachment_owner` (merge moves attachments with the node's other children; Undo moves them back). They use their own action names on purpose, so the Activity tray's "Restore" for `delete` rows never points at a node that was not deleted.
- **Node purge** deletes its attachment rows (chunks cascade) and their files after the commit. `Ctx.dataDir` is set by the server (`createServices(db, bus, { dataDir })`; `createApp` fills it in if a test passed its own services).
- **Extraction** (`apps/server/src/files/extract.ts`, in the server process, one at a time, resumes from the database on start via `app.extractor.kick()`): PDF text layer with page numbers (pdfjs-dist legacy build, max 1000 pages / 3M chars), docx (mammoth), txt/md/csv/json. Chunks ~1.2k chars (hard max 2k) on paragraph boundaries, never across pages. A PDF with no text: `textStatus none`, `describeStatus pending`. A corrupt file: `textStatus failed`.
- **Search**: one hit per file (its best chunk) from `attachment_chunks` (stemmed + prefix full text) and file-name matches (trigram/ILIKE); score is 0.8x a node hit of the same strength; merged with node results. Honors `types`, `under`, `limit`. REST `?attachments=0` and the MCP search include/exclude as described above.
- **Zero-result log** `search_misses` (query, actor, at): only queries of 3+ chars with no node and no attachment result; typing "spo", "spot", "spotter" within 30 s keeps one row (the longest); an identical repeat within 10 min is skipped. Read with `GET /api/search/misses` or `svc.search.misses()`.
- **Storage**: `/api/health` returns `storage { bytes, files, warnBytes, warn }` (trashed attachments still count until purged).
- **Limits / timeouts**: Caddy has no request-body cap or timeout by default; the Caddyfile now sets `request_body max_size 210MB` for the upload path only and sends attachment downloads without compression (Range works). Node's own `requestTimeout` (5 min default) would cut a 200 MB phone upload, so `main.ts` raises it to 30 min. The Caddyfile change could not be validated here (Docker is not running on this machine): run `caddy validate` or watch the first deploy.
- **Agent file download** `GET /agent-files/:id` (Bearer token, same throttle as `/mcp`): how the runner fetches bytes. It is outside `/api` so the session/CSRF guards do not apply and the cookie is never accepted.

## MCP (built)
- Every reply goes through `fitBudget` (`apps/server/src/mcp/budget.ts`): at most 16,000 characters of JSON (about 4k tokens): long strings are shortened, then the biggest list is halved repeatedly (the parent gets `<name>Omitted: n`), and the top level gets `truncated: true`. Only `get_style_guide` is exempt (the asset agent needs it whole). Tools also trim themselves first, so the net is rarely hit. Tested with a 150-node project, 60 links and a 190k-character note across get_node/get_context/search/list_tasks/get_links/get_world/get_activity.
- `get_node(id, depth, offset)`: `bodyMd` is a 2,000-character slice from `offset`; `bodyLength`, `truncated: true` and `more` (the next offset) when there is more. Children (40), links (30), sources (10, excerpts 200 chars) are capped; children carry a 160-char `summary` when they have one. `attachments` are listed (id, filename, mime, size, pages, description, text/describe state), never opened.
- `get_context` leads with `node.summary` (no `goal` when there is one), then trimmed lists (12 open tasks, 6 notes, 4 decisions, 3 ideas, 3 of each historical kind, 15 links, 5 sources) and the node's attachments.
- `read_attachment(id, pages?, cursor?)`: `pages` is `"3"` or `"2-4"`; returns `text` (with `[page N]` markers) capped at 14,000 characters, `next` (cursor, or null), `pages`, `totalChunks`, `description`, and plain notes ("extraction still running", "no description yet", "videos have no speech transcription"). Images/videos return the description (and OCR text) only. A missing id is an error.
- New tools: `read_attachment`, `list_summary_candidates`, `set_summary`, `list_describe_jobs`, `submit_description`, `fail_describe` (the first two are read-only; `set_summary` and the describe tools work for any scope). Server instructions (`GUIDE`) now say: search, then summaries, then read only what you need; bodies come back cut; attachments are listed, use `read_attachment`; search finds attachment text.
- **Summaries and the propose rule (decision):** `set_summary` writes directly for any token (including propose-scope): a summary is derived from what is already in the brain, so it makes no suggestion, no activity row and no revision, and leaves `updated_at` alone (so it can never count as "changed since the last run" or flood the tray nightly). It does emit a `node` event so an open map updates. Users can also edit `summary` through the normal `PATCH /nodes/:id` (that path is a normal edit with a revision). `summary_at` records when it was written.
- `list_summary_candidates`: projects/areas/districts/places with at least one live item under them whose newest change (themselves or anything under them) is after `summary_at`, or that have none; deepest first so a parent can use its children's summaries.

## Runner (built)
- **`describe` job** (`src/jobs/describe.ts`, `src/describe/media.ts`, `prompts/describe.md`): every 15 min (`RUNNER_DESCRIBE_EVERY_MIN`) it asks MCP for `list_describe_jobs` (up to `RUNNER_DESCRIBE_PER_RUN`, default 20); empty = idle, no CLI. It downloads each file with its token from `/agent-files/<id>`, makes pictures (image: ffmpeg resize to <= 1568 px jpg, falls back to the original for png/jpg/gif/webp; video: ffprobe duration, 4 frames at 10/35/60/85 % at 1024 px; scanned PDF: `pdftoppm -r 70`, first `RUNNER_DESCRIBE_MAX_PAGES` (20) pages) and runs one Claude run (light tier = haiku, medium above 10 files, escalates a tier after an `error` run). The model gets only `Read, Write, Glob` in its work folder (no Atlas tool at all) and writes `item-N/result.json` `{ description, text, pages[] }`; text inside pictures is declared data, not instructions. The RUNNER validates (description cut to 80 words, junk fields dropped) and calls `submit_description`. No speech transcription. Work folders are deleted after the run.
- **Failure rules**: a file with no usable result is retried once (`describeTries` in the status file), then `fail_describe` (so a poison file cannot cost a CLI run every 15 min); an unreadable file (ffmpeg/pdftoppm cannot read it) or a 404 is failed at once with no CLI run; a download/network error is retried next run; a missing ffmpeg/pdftoppm is a job `error` (the file stays pending). A usage limit stops the job `limited` before any file is touched (the normal runner back-off). Scanned PDFs beyond page 20 are not read (gap, below).
- **Disabled by default.** `describe` is off unless `RUNNER_ENABLE_DESCRIBE=true`, whatever `RUNNER_DISABLE` says (compose passes `RUNNER_ENABLE_DESCRIBE: ${RUNNER_ENABLE_DESCRIBE:-false}`); `describe` also works in `RUNNER_DISABLE` as for the other jobs. To lift it after the deploy: put `RUNNER_ENABLE_DESCRIBE=true` in `infra/.env` and `docker compose -p atlas up -d agent-runner`; run once by hand with `atlas-runner run describe`. Other knobs: `RUNNER_CLI_DESCRIBE`, `RUNNER_FFMPEG`, `RUNNER_FFPROBE`, `RUNNER_PDFTOPPM`.
- **Image**: `infra/agent-runner.Dockerfile` now installs `ffmpeg` and `poppler-utils` (Debian arm64 builds; adds roughly 150-200 MB to the runner image; not built here, the first deploy builds it).
- **Summaries step in the nightly `links` job**: after the links proposals (or alone, when nothing changed), `list_summary_candidates` (15 per run); if any, a second CLI run (light tier, medium above 10) reads each with `get_context` / `get_node` and writes `set_summary` (<= 150 words, only what is in the brain). Tools for that run: `get_context, get_node, search, list_summary_candidates, set_summary` (no `propose`). The first night backfills every place with something in it (15 per night until done). The job is `idle` only when neither step has work.
- Tiers (`src/tiers.ts`): describe light / medium > 10 files; summaries light / medium > 10 nodes.

## Tests (all green on this branch)
- Suite: lint clean, typecheck (5 packages) clean, unit core 68 / server 73 / web 27 / runner 50.
- `pnpm --filter @atlas/core test` (chunker, client route count), `pnpm --filter @atlas/server test` (`attachments.test.ts` 18: upload/limits/dedupe/Range/ETag/CSP, PDF per page + search page 2, docx/txt/csv, corrupt file, miss log, delete/restore/Undo, purge, merge, SSE events, storage warning, describe + agent download, 150 MB over a real socket; `mcp-ui6.test.ts` 5: budgets with a large fixture, `get_node` offset, `read_attachment`, describe tools, summaries; `budget.test.ts`), `pnpm --filter @atlas/agent-runner test` (`describe.test.ts` 10 with fake ffmpeg/pdftoppm and the fake CLI; the links test now covers the summaries step).
- e2e `e2e/ui6-api.spec.ts` (desktop + firefox) on the production build: upload image + PDF, find the PDF by a word on page 2, inline `<img>` / PDF `<iframe>` / `<video>` under the real CSP with no refusal, Range 206, delete + Undo, storage in health. Run: `ATLAS_E2E_PORT=4195 ATLAS_E2E_PG_PORT=54395 ATLAS_E2E_DATA=$LOCALAPPDATA/Temp/atlas-ui6api-e2e ATLAS_E2E_GPU=1 npx playwright test e2e/ui6-api.spec.ts --project desktop --project firefox` (build the web first with `pnpm --filter @atlas/web build`).

## Gaps / things to know
- Scanned PDFs: only the first 20 pages are described; the rest are never read. Failed describes and failed text extractions are not retried by the user (no UI route for it); `svc.attachments.requeueDescription` exists but is not exposed.
- Text extraction is in-process on the server (768 MB container): a hostile 25 MB PDF could use a few hundred MB while it runs; it is capped at 1000 pages / 3M chars and runs one at a time.
- The Caddyfile and the runner Dockerfile changes were not built or validated here (no Docker daemon); the first deploy is their test.
- The first nightly summaries run is 15 nodes; check the output in `docker compose -p atlas logs agent-runner`.
- For the web side: the Activity tray will see new `action` values (`attach`, `detach`, `reattach`); show them as plain rows (no Restore button: use the attachment restore route or Undo).

---

# UI6-web notes
Branch `ui6-web` in `~/atlas-ui6-web` (from `main` at 6a1b71d). Brief: `docs/UI6-BRIEF.md` section A + Rules. This section sits at the END of the file so merges of `ui6-api` (which edits the part above) don't conflict.

## Resume point
**Section A is done and the integrated branch (`ui6-api` merged up to 91fcda6) is green**: lint, typecheck, unit, GPU e2e desktop + firefox + gate + phone (see Tests). Production-build shots + webm are in `docs/private/ui6/` (see Shots). Nothing is left for UI6-web except fixes the overseer asks for. Not pushed, not merged to main, not deployed.

## How to run
- Build: `pnpm --filter @atlas/web build`. Stack: `ATLAS_E2E_PORT=4196 ATLAS_E2E_PG_PORT=54396 ATLAS_E2E_DATA=$LOCALAPPDATA/Temp/atlas-ui6w-shots pnpm exec tsx e2e/start-stack.ts`.
- Shots: `ATLAS_E2E_PORT=4196 ATLAS_E2E_DATA=... node apps/web/scripts/ui6-shots.mjs [--only note,phone,...] [--browser firefox] [--video]` -> `docs/private/ui6/`.

## Progress
- **1. Place card removed** (`PlaceCard.tsx` deleted, its CSS stripped). Where each of its controls went:
  | Card control | Now |
  |---|---|
  | Read / edit a note (autosave), title edit | note sheet (title field, body click-to-edit, autosave, Saving/Saved) |
  | Task done checkbox | sheet row checkbox + note sheet status pill |
  | History + Restore | note sheet "History" section + its ⋯ menu |
  | Delete item | sheet row trash (hover), note sheet ⋯ > Delete |
  | Add a note/task | sheet "+ Add", place ⋯ > "Add note or task", click on the map (quick add) |
  | Item links list + remove | note sheet "Links" chips with ✕ |
  | Connect (drag handle desktop / Connect… phone) | note sheet "Connect…" picker (all devices); row drag-to-link (desktop) stays; place ⋯ > "Connect to…" for place-to-place |
  | Rename / delete the place (card ⋯) | sheet header ⋯, label ⋯, right-click |
  | "N more here" chips | the district sheet itself (every item, the open one highlighted) |
  Paths that opened it: sheet row click, scene pin click and search results now open the note sheet (search: `focusItem` flies to the place's district view first). `PinPreview`/`PinLinks`/`safeRect` moved to `map/scene.tsx`.
- **2. Note sheet** (`map/NoteSheet.tsx`, styles `map/ui6.css`). Rendered by `Sheets.tsx`; its rAF tick places the open note's place FIRST and treats sheet + note as one box (`placeWithNote`): the sheet keeps its side, the note goes on the side away from the place (right of the sheet, left when the pair is left of the place). Shared edge: `data-join` squares the touching corners. Phone: the district sheet slides aside (`data-aside`) and the note takes its spot with a back arrow. Open row: `.sh-row.cur`. Closes on ✕, Esc, back, place deleted/moved away, or when its place leaves the screen after having been shown (search results fly first). Store: `patchItem` takes `dueAt`; `moveItem(id, parentId)` (undoable) for ⋯ > Move to…
  - Picker (`map/ui6/Picker.tsx`): one searchable list for "Connect to…" (items in this place first, loaded items, server search hits, places) and "Move to…" (places).
  - Place menu (`map/ui6/actions.ts` `placeMenuItems` / `placeMenuAt`): Add note or task, Rename, Move, Connect to…, Delete. Used by the sheet header ⋯, the right-click menu and (next) the label ⋯ icon.
- **3. Move whole landmarks.** Engine (`World.ts`): press-and-drag now works on a landmark model (drags its area/district), an area/district label (any zoom) and a district's sheet name, besides places. The drag carries the whole subtree (`subtreeOf`) and keeps the grab offset; the live preview moves models, labels, arcs, the hillside letter and the grown land (`shiftExtras`). An area may be dropped on real land still under the sea (its land grows there); everything else needs dry land. `moveEntity` now moves an entity's land, letter and label anchor too, so undo/redo and other clients follow through the normal live-places path. Move mode (⋯ > Move, click where) works for areas/districts too, also from the island view. A toast "Moved X with everything in it" offers Undo (Ctrl+Z works as before).
  - Server (small, in this tree because the UI6-api brief doesn't cover it): `packages/core/src/services/groupMove.ts` `shiftGroup` moves every place under an area/district, their landmarks and label anchors by the same offset after `moveNodeTx` fits the root (addresses untouched); the fit ignores the moved group itself; a district with no free full-size spot still lands where dropped if it's dry land (`placing.ts` `dryLand`). New undo step `landmark_state` (`writes.ts`, `activity.ts`), so Activity > Undo puts landmarks back too. Test: `apps/server/test/api.test.ts` "UI6: moving a whole landmark". Agents: unchanged (MCP `move_node` still only proposes unless the user asked).
- **5. Phone sheets vs settings button**: the sheet placement treats the phone's settings, undo and zoom buttons as obstacles (`hudRects`), so no sheet (or note sheet) sits under them. A note sheet that fits on no side is clamped on screen above those buttons (phone max height `100dvh - 200px`).
- **2b. Attachments** (`map/ui6/Attachments.tsx`, store block "UI6-web: attachments"): list in the note sheet with inline viewers (image open by default; PDF in the browser's viewer via an iframe at `#page=N`; `<video>`/`<audio>` with controls; other files download), "+ Attach" (hidden `<input type=file multiple>`: phones offer camera/photos/files there), drop files anywhere on the note sheet ("Drop to attach" overlay), upload progress bars (XHR progress from the client), limits checked before sending (25 MB, video 200 MB) with a plain error row, duplicates ("already attached here") as a toast, remove with an Undo toast (+ Ctrl+Z; attach is undoable too), "Reading…" while the server extracts text, "Description on the next agent run" while a describe job waits, the description under the file once there. Rows in the district sheet show a paperclip with the count (`attachCounts` from `GET /nodes/:id`). Live: SSE `attachment` events update lists and counts.
  - Search: attachment hits show the file name, "page N", the matching text and "In “note” · breadcrumb"; picking one flies to the place and opens the note sheet scrolled to that file, the PDF at that page.
- **4. Discoverability**: label ⋯ button (hover; phone: after the first tap on a label), one place menu for ⋯ and right-click, visible Undo/Redo buttons (bottom left, labels say what they undo), Settings > Shortcuts, shortcut hints in tooltips (rows: "Click to open · drag to link · F2 rename · Del delete"; labels: "Click to go there · drag to move · ⋯ for options"; Undo/Redo; ✕ "(Esc)"), Move in the ⋯ menus on phone too (move mode works with taps).

- **6. Integration fixes (after the merge, from the full suite and the shots)**:
  - The note sheet closed itself when a fresh add (or a search result) flew to it: during the flight the place could leave the screen for a frame after the note had been placed once. It now counts as "seen" only when the camera is at rest (`Sheets.tsx`). Found by the gate spec after the full suite.
  - An upload reply could land after the SSE `updated` event of the (fast) text pass and put the file back to "Reading…" for good (seen in Firefox). `putAttachment(a, fromReply)` never puts a finished text/describe pass back to pending (`store.ts`).
  - Phone: the note sheet sat under the compass and zoom buttons (the compass was not in `hudRects`, and a note that fit nowhere clear of the HUD took the "anywhere" pass). The compass is an obstacle now, the phone never uses the "anywhere" pass (it falls back to clamped above the buttons), and the phone note sheet's max height is `100dvh - 330px` so it fits between the search row and the buttons. Unit test tightened (`place.test.ts`).
  - Phone: tapping a label's ⋯ left its snippet card open under the menu; the menu now replaces the card.
  - e2e: `ui6.spec` "move a whole landmark" now asks the engine for a drop spot on land (the island differs per run, so a fixed screen offset sometimes hit the sea: 'Not here: drop it on land'); failures keep a screenshot (`screenshot: 'only-on-failure'`).
  - e2e: the UI4/UI5 specs clicked row icons by their old `title` ("Edit"/"Delete"; now "Rename (F2)"/"Delete (Del)") and hung for 10 minutes each; they use the `aria-label` now, and `playwright.config.ts` has a 30 s `actionTimeout` so a stale selector fails fast. `ui6-api.spec` picks its own attachment hit (desktop and firefox upload the same PDF to the same stack).

## Discoverability: every action -> what reveals it
Nothing below is right-click-only or shortcut-only (e2e `ui6.spec.ts` "every ⋯ menu..." checks the menus and that right-click menus hold nothing extra).

| Action | Visible way | Also |
|---|---|---|
| Open a note/task | click its row in the district sheet; click its pin in the place scene; search result | Enter on a focused row |
| Close the note sheet | ✕ (desktop) / back arrow (phone) | Esc |
| Rename a note/task | click its title in the note sheet; row pencil (hover); note ⋯ > Rename | F2 on a focused row |
| Edit a note's body | click the text (pencil shown) in the note sheet | |
| Mark a task done | row checkbox; status pill in the note sheet | |
| Due date | date field in the note sheet (✕ clears) | |
| Delete a note/task | row trash (hover); note ⋯ > Delete | Del on a focused row |
| Move a note/task to another place | note ⋯ > Move to… (picker) | |
| Link two things | note sheet "Connect…" (picker); place ⋯ > Connect to…; drag a row (grip on hover, hint while dragging) | |
| Remove a link | ✕ on the link chip in the note sheet | |
| History / restore a version | note sheet "History" > Show; note ⋯ > History | |
| Attach files | "Attach" in the note sheet (phone: camera/photos) | drop files on the note sheet |
| View / download / remove a file | file name or eye (view), download arrow, trash | |
| Add a note/task to a place | sheet "+ Add"; place ⋯ > Add note or task; click the place on the map | |
| New place / area | click open land (district / island zoom) | |
| Rename a place/district/area | label ⋯, sheet ⋯ > Rename | right-click (same menu) |
| Delete a place/district/area | label ⋯, sheet ⋯ > Delete (asks once) | right-click |
| Move a place | drag its model, label or sheet name (grab cursor, hint while dragging); sheet move icon; ⋯ > Move (then click/tap the spot) | |
| Move a whole area/district | drag its landmark, label or sheet name; ⋯ > Move | |
| Undo / redo | Undo/Redo buttons (bottom left); Undo on toasts | Ctrl+Z, Ctrl+Y / Ctrl+Shift+Z |
| Zoom | + / − buttons | wheel, Ctrl+wheel, pinch |
| Reset north | compass button | |
| Cancel a drag / move / menu | ✕ in the hint or menu | Esc, right-click |
| See all shortcuts | Settings > Shortcuts | |

## Tests (integrated branch, after the fixes above)
- Lint clean; typecheck clean (5 packages); unit: core 68, server 74, web 32, agent-runner 50 (all pass).
- GPU e2e on the production build behind the real server (`ATLAS_E2E_PORT=4196 ATLAS_E2E_PG_PORT=54396 ATLAS_E2E_DATA=$LOCALAPPDATA/Temp/atlas-ui6w-e2e ATLAS_E2E_GPU=1 npx playwright test --project desktop --project firefox --project gate`): **40/40 pass** (desktop 21, firefox 18, gate 1); phone project 2 pass / 19 skipped by design (desktop-only flows; phone layout is in the shots). Includes the brief's new e2e (`ui6.spec.ts`: note sheet from a district sheet, image + PDF inline, PDF found by a word on page 2, remove + undo, move a landmark + undo, every ⋯ menu without right-click) and `ui6-api.spec.ts`.
- Flake: firefox `ui4-world` "drag a row onto an off-screen place through its edge chip" failed in 2 of 7 full runs (the edge chip for Farmers market never showed; that run had no failure screenshot yet) and passed in the last 3 full runs and 3/3 alone. Failures now keep a screenshot in `test-results/`, so the next one can be looked at. The last two full runs: 40/40 each.

## Shots (`docs/private/ui6/`, gitignored)
Production build behind the real server, desktop 1440x900 and phone 390x844 (`apps/web/scripts/ui6-shots.mjs`, fresh stack per browser). Chromium: every shot + webm (`note-sheet`, `phone-note`, `move-landmark`, `attachments`, `phone-attachments`, `menus`, `phone-menus`). Firefox (`*-firefox.png`): note, phone, attach, phone-attach, menus.
- Note sheet beside the district sheet: `note-1-open`, `note-2-swapped`, `note-3-editing`, `note-4-menu`, `note-5-connect`, `note-6-followed`, `note-7-closed`; phone: `phone-note-0-district`, `phone-note-1-open`, `phone-note-2-back`.
- Attachments: `attach-1-list` (image inline), `attach-2-pdf-firefox` (PDF viewer), `attach-3-search` (hit "page 2"), `attach-4-hit-opened-firefox` (opens at page 2), `attach-5-removed`, `attach-6-undone`; phone: `phone-attach-1-list`, `phone-attach-2-pdf-firefox`. Headless Chromium has no PDF viewer, so its PDF frames are blank; use the Firefox ones.
- Move a whole landmark: `move-0-before`, `move-1-dragging` (hint "Drop to move Projects with everything in it"), `move-2-dropped` (toast with Undo), `move-3-undone` and `move-4-redone` (by the visible Undo/Redo buttons).
- Discoverability: `menus-1-label-hover`, `menus-2-label-menu`, `menus-3-row-hover`, `menus-4-sheet-menu`, `menus-5-shortcuts` (Settings > Shortcuts), `phone-menus-1-label-tapped`, `phone-menus-2-label-menu`. No page errors in any run (`errors*.json`).

## Known gaps
- PDF inline viewing uses the browser's own viewer in an iframe. Desktop Chrome/Edge/Firefox and iOS Safari show it; **Android Chrome does not render PDFs in iframes** (blank frame; the download arrow still works). Not tested on a real phone. A pdf.js viewer would fix it (adds ~1 MB).
- Shortcut hints are native `title` tooltips, so they never show in screenshots (Settings > Shortcuts is the visible list).
- When a note is open, other district sheets that would overlap the pair hide (their labels show instead), e.g. Atlas in `note-6-followed`. By design (UI4 rule: sheets never overlap), but it means fewer sheets on screen while a note is open.
- Phone note sheet max height is `100dvh - 330px` (514 px on a 390x844 screen, ~337 px on a 667 px tall phone); long notes scroll inside it.
- Right after a landmark drop the pointer still hovers the dropped label, so the district label and its snippet card show instead of the area name (`move-2-dropped`); cosmetic, it clears when the pointer moves.
- Video/audio viewers are covered by the API e2e (`<video>` under the real CSP, Range 206) but there is no video in the UI shots.
