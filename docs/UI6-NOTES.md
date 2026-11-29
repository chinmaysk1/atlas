# UI6-api notes

Branch `ui6-api` (from `main`). Brief: `docs/UI6-BRIEF.md` section B. The web side (`ui6-web`) has its own copy of this file.

## Resume point
**Steps 1-3 done:** contract, attachments (storage, routes, extraction, search, miss log), MCP (read_attachment, budgets, summaries, describe tools) committed with tests. Next: runner `describe` job (+ summaries in the nightly links job, ffmpeg/poppler in the runner image, RUNNER_DISABLE default), Caddy upload limits, docs, full suite. Nothing is pushed or deployed.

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
