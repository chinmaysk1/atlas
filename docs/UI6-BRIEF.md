# UI round 6 + attachments + agent context (brief)

User decisions, 2026-11-28 ~20:30 (after approving UI round 5). Recorded in PLAN §1d. Two agents joined by a contract, like P2:

- **UI6-api** (branch `ui6-api` from `main`, in `~/atlas`): server, MCP, agent runner. Commits **"UI6 contract"** FIRST (types + client in `packages/core/src/api/contract.ts` / `client.ts`, plus a short API section in `docs/UI6-NOTES.md`), then builds it.
- **UI6-web** (branch `ui6-web`, worktree `~/atlas-ui6-web`): web app. Starts with UI items that need no new API; uses the contract once the "UI6 contract" commit exists on `ui6-api` (merge `ui6-api` into `ui6-web` whenever it moves). Integration happens on `ui6-web`.

Progress logs: `docs/UI6-NOTES.md` in each tree, with a "Resume point" at the top updated after every step.

## A. Web (UI6-web)

1. **Remove the place card** (`PlaceCard.tsx` and every path that opens it: sheet row click, pin click in the place scene, search result). The user never found it; its controls exist elsewhere. Keep whatever it did that has no other home by moving it to the sheet or the note sheet (adding a note, connect, rename, delete); list in the notes where each control went.
2. **Note sheet that extends from the district sheet.** Clicking a note/task row in a district sheet opens a **second sheet attached to that sheet's side**, with the note as its main focus. The district sheet stays put; the note sheet sits flush against its free side (right preferred; left if no room), same glass style, joined visually (shared edge/leader). It shows: title (editable), type + status (task checkbox, due date), full body (markdown, editable, autosave, revisions), links (with Connect), **attachments** (list + inline viewers: images, PDF viewer, video player; other files download), "+ Attach" (file picker; drag-and-drop files onto the note sheet; phone: camera/photos), ⋯ menu (rename, move, delete). Clicking another row swaps the note; ✕ or Esc closes it; the open row is highlighted in the district sheet. It follows the district sheet when the camera moves; if the place goes off screen it closes. Upload progress shown; limits enforced client-side too (25 MB per file, 200 MB for video), with a plain error message.
   - **Phone:** no room side by side: the district sheet slides aside and the note sheet takes its spot, with a back arrow.
   - Search results for a note/task/attachment: fly to the place and open that note sheet (attachment results scroll to the attachment and its page).
3. **Move whole landmarks** (areas/districts with their kit landmarks, not only places). Same press-and-drag as places (and the ⋯ menu "Move"); the landmark, its places and its land move together; the server fits the drop and keeps addresses stable; Undo (Ctrl+Z) works. Agents still only propose moves.
4. **Discoverability pass: nothing hidden.** Every action must be visible on screen without knowing a shortcut or right-click:
   - Hover a landmark/area/district/place label → a ⋯ options icon next to the name (rename, move, delete, add note); on phone a tap on the label shows it.
   - Sheet rows: visible hover icons (already partly there; check every row type).
   - Drag affordances (move, link) show a grip/hint on hover.
   - Keyboard shortcuts (Ctrl+Z/Y, Del, F2, Esc) are listed in a "Shortcuts" row in Settings and shown in tooltips.
   - Right-click menus stay, but each of their items must also exist in a visible ⋯ menu.
   - In `docs/UI6-NOTES.md`, write a table: every user action → the visible thing that reveals it. Nothing may be right-click-only or shortcut-only.
5. Phone sheet near the bottom must not sit under the settings button (UI5 gap).

## B. Server, MCP, runner (UI6-api)

### Attachments
- Table `attachments` (id, node_id, filename, mime, size, sha256, storage path, created_at, deleted_at, `text_status` none|pending|done|failed, `describe_status`), plus `attachment_chunks` (attachment_id, ordinal, page, text, tsvector). Migration. Soft delete with Undo, like nodes; purge removes the file.
- Files on the data volume (`/data/files/<id>`), streamed upload (no whole-file buffering), sha256 dedupe per node. Limits: 25 MB per file, 200 MB for `video/*`; reject others with a clear error. Total Atlas files > 5 GB → a warning in Settings and in the health endpoint. Check Caddy/server body limits and timeouts for 200 MB uploads.
- REST: upload (multipart), list per node, download/inline (`Content-Disposition`, Range support for video), delete/restore. Behind the session + CSRF like the rest; CSP must allow the inline viewers (blob/PDF). Activity log + SSE events so other clients update live.
- **Text extraction on the server** (on upload, in the background, ARM-friendly pure JS): PDF text layer (pdfjs-dist or similar) with page numbers; docx (mammoth); txt/md/csv/json. Chunk ~1–2k chars on page/paragraph boundaries into `attachment_chunks` with a tsvector. A PDF with no text layer → `text_status = none` and a describe job (below).
- **Search** includes attachment chunks: results of kind `attachment` carry node id, attachment id, filename, page, snippet. Same Postgres full-text + trigram approach (no embeddings). **Log zero-result searches** (query, time, actor) in a small table so meaning-based search can be judged later from real misses.

### Agent context (keep agent context small)
- **MCP `read_attachment(id, pages?|chunk range)`**: returns extracted text for a page range, capped (~4k tokens, ~16k chars) with a "next" cursor; images/videos return their description + file metadata. Never a whole large file in one call.
- **MCP `get_node` / `get_context` budgets:** long bodies are cut (~2k chars) with `truncated: true` and a `more` cursor (or `get_node(id, offset)`); every MCP response stays under ~4k tokens (test this with a large fixture). Attachments are listed (filename, mime, size, page count, description) but not inlined.
- **Summaries:** `nodes.summary` (≤ ~150 words) for projects/areas/districts/places. `get_context` leads with it. The nightly **links** job also refreshes summaries of nodes that changed since its last run (through MCP `update_node` with a summary field, or a suggestion if that's the house rule for agent writes; pick the one that fits the existing propose rules and say which in the notes). Light tier unless many nodes.
- Server instructions in `mcp/tools.ts`: tell agents to search → read summaries → read only what they need; mention `read_attachment`.

### Runner job `describe` (new)
- For images, videos, and PDFs without a text layer: a light-tier (Haiku) Claude run writes a short description (≤ 80 words) + any visible text (OCR) into `attachment_chunks` (so search finds it) and sets `describe_status`. Video: ffmpeg (add to the runner image, ARM) extracts 3–4 frames; the description comes from them. **No speech transcription** (agreed limit). Scanned PDFs: render pages (cap 20 pages per file per run) and read them.
- Follows the existing runner rules: tiers (`src/tiers.ts`: light; > 10 items medium), daily cap, back-off, lock, `RUNNER_DISABLE` (add `describe`), fake-CLI tests. Keep it disabled by default on deploy until the overseer lifts it.

## Rules (both agents)
- Discoverability (A.4) applies to anything new you add.
- Lint, typecheck, unit, GPU e2e (desktop + firefox) pass before reporting. Verify the PRODUCTION build behind the real server (CSP!), not only Vite. New e2e: open a note sheet from a district sheet, attach an image + a PDF, see them inline, find the PDF by a word on page 2 in search, delete + undo the attachment, move a landmark + undo, every ⋯ menu reachable without right-click.
- Shots + short webm recordings in `docs/private/ui6/` (desktop 1440x900 + phone 390x844).
- Commits with the repo's git identity (Gmail), no co-author or session trailers. Do not push or deploy; don't touch the VM.
- Report in under 15 lines: commits, tests, shots, gaps.
