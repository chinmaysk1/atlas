# UI6-api notes

Branch `ui6-api` (from `main`). Brief: `docs/UI6-BRIEF.md` section B. The web side (`ui6-web`) has its own copy of this file.

## Resume point
**Step 1 done (contract committed, "UI6 contract").** Next: migration + attachments service, upload/download routes, extraction + chunks, search, MCP, runner `describe`, tests. Nothing is pushed or deployed.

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

---

# UI6-web notes
Branch `ui6-web` in `~/atlas-ui6-web` (from `main` at 6a1b71d). Brief: `docs/UI6-BRIEF.md` section A + Rules. This section sits at the END of the file so merges of `ui6-api` (which edits the part above) don't conflict.

## Resume point
Steps 1, 2 (shell), 3 and 5 committed. `ui6-api` merged at its contract commit (52b742d). Next: discoverability pass (label ⋯ icon, grips, Shortcuts row, tooltips, the action table), then attachments in the note sheet + attachment search hits, then e2e + full suite.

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
- **5. Phone sheets vs settings button**: the sheet placement treats the phone's settings and zoom buttons as obstacles (`hudRects`), so no sheet (or note sheet) sits under them.
