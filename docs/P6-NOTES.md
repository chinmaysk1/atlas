# P6 importer and seed

## Resume point

P6 is implemented and verified locally on `p6-importer`. The remaining phase gate is the first live import and the user's review of the resulting suggestions.

## Report

- **Commits** · `cd61bfa` Windows importer, `08b2754` server queue and extraction, and the verification commit that adds this report.
- **Checks** · ESLint, TypeScript across six packages, the production web build, and 227 Vitest tests passed (core 68, server 77, runner 51, web 27, importer 4). Checks used installed Node 22 and package binaries because the worktree's normal Node and pnpm launchers were unavailable to the sandbox. Database tests used throwaway local Postgres.
- **Real local dry run** · 226 history files, 3,166 excerpts (836 Codex, 2,330 Claude), zero read errors, five redacted samples generated, zero uploads. This report retains counts only.
- **Gaps** · Live token setup, Task Scheduler registration, and first-batch review remain pending. The hourly task uses the signed-in Windows account. The credential ACL was verified with a fake token in a temporary directory.
- **Git** · The branch commits use the configured identity. Windows denied writes to the linked-worktree index, so verification used an alternate index. The default index may show stale staged changes until it is refreshed against HEAD. Everything stayed local.

## Step 1 · Windows importer

- Inspected the local Codex and Claude JSONL record shapes read-only. The importer selects typed user and assistant text, discards oversized messages and tool or metadata records, and redacts before splitting into UTF-8 excerpts.
- The first real-history dry run read 226 files and selected 3,430 excerpts (835 Codex, 2,595 Claude), with five samples and zero read errors. Only counts were retained here.
- The importer builds with the existing toolchain and its four fixture tests passed. The sandbox account cannot execute the NVM Node installation. The first checks used the Node runtime bundled with VS Code, and later checks used the Node 22 binary bundled with RStudio. No package downloads were needed.
- The final redaction pass also drops shell and IDE metadata blocks, handles self-closing tags, and redacts IPv4 addresses followed by punctuation.

## Step 2 · Import queue, extract job, and Settings

- Migration `0005_p6_imports.sql` adds the import queue and token scope. Uploads use `POST /api/import` with an import-only token. The server limits requests to 256 KiB, batches to 40 excerpts, and text to 2 KiB per excerpt. Both the stable ID and normalized text hash are unique.
- The runner claims up to 40 excerpts for 45 minutes with its existing token. The CLI receives grouped excerpts, prior source matches and possible parents in a temporary directory. The runner validates its output and acknowledges the claim. One database transaction creates the review suggestions and marks excerpts processed. Failed runs release the claim and crashes recover when it expires.
- The server checks normalized titles against existing nodes and earlier suggestions in every review state. Sources are taken from the claimed excerpts, including the original chat timestamp. The first approval on a blank island creates a Projects area. Subsequent approvals reuse that area.
- Settings displays the last accepted upload, unique excerpts received, unprocessed excerpts, and proposals created across review states. The authenticated contract is `GET /api/import/status`. The fixture inbox still works as a fallback.

## Step 3 · Verification

- Server tests cover scope isolation, byte and batch limits, normalized dedupe, concurrent claims, ownership, lease expiry, and approving the first projects on a blank island. The fake CLI tests cover server-backed extraction, inbox fallback, retry, original source timestamps, and duplicate suppression across review states.
- When live setup is authorized, mint a token with `create-token --name windows-importer --scope import` and follow the Windows setup steps. The first suggested projects, tasks, and decisions appear in the review queue. [Importer README](../apps/importer/README.md)
