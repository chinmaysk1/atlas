# P6 importer and seed

## Resume point

Steps 1 and 2 are built. Step 3 is running the full suite and recording the final dry-run counts and handoff.

## Step 1 · Windows importer

- Inspected the local Codex and Claude JSONL record shapes read-only. The importer selects typed user and assistant text, discards oversized messages and tool or metadata records, and redacts before splitting into UTF-8 excerpts.
- The first real-history dry run read 226 files and selected 3,430 excerpts (835 Codex, 2,595 Claude), with five samples and zero read errors. Only counts were retained here.
- The importer builds with the existing toolchain and its four fixture tests passed. The sandbox account cannot execute the NVM Node installation. The first checks used the Node runtime bundled with VS Code, and later checks used the Node 22 binary bundled with RStudio. No package downloads were needed.
- Windows Task Scheduler registration and credential ACL changes are left for the live installation. Only the read-only CLI was run against the real history.

## Step 2 · Import queue, extract job, and Settings

- Migration `0005_p6_imports.sql` adds the import queue and token scope. Uploads use `POST /api/import` with an import-only token. The server limits requests to 256 KiB, batches to 40 excerpts, and text to 2 KiB per excerpt. Both the stable ID and normalized text hash are unique.
- The runner claims up to 40 excerpts for 45 minutes with its existing token. The CLI receives grouped excerpts, prior source matches and possible parents in a temporary directory. The runner validates its output and acknowledges the claim. One database transaction creates the review suggestions and marks excerpts processed. Failed runs release the claim and crashes recover when it expires.
- The server checks normalized titles against existing nodes and earlier suggestions in every review state. Sources are taken from the claimed excerpts, including the original chat timestamp. The first approval on a blank island creates a Projects area. Subsequent approvals reuse that area.
- Settings displays the last accepted upload, unique excerpts received, unprocessed excerpts, and proposals created across review states. The authenticated contract is `GET /api/import/status`. The fixture inbox still works as a fallback.
- Git denied writes to the linked-worktree index. The commits use the configured Git identity, an alternate local index, and the shared branch ref. The worktree's original index is untouched and may show stale status until it is refreshed by the owner.
