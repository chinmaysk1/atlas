# P6 Importer + seed (brief). Built by Codex (user's choice, 2026-11-28)

Branch `p6-importer` (from `ui6-api`), worktree `~/atlas-p6`. Progress log: `docs/P6-NOTES.md` with a "Resume point" at the top, updated after every step. PLAN §8 (importer) and §10 (P6 gate) are the spec; this brief adds detail.

## 1. `apps/importer` (Node CLI for the user's Windows PC)
- Reads `~/.codex/sessions/**/*.jsonl` and `~/.claude/projects/**/*.jsonl` (look at the real files' shapes on this PC first; read-only, never modify them). One cursor per file (byte offset + inode/size/mtime guard, so a rewritten file restarts cleanly), kept in `%LOCALAPPDATA%\atlas-importer\state.json`.
- Keeps user and assistant TEXT only. Drops tool calls/results, images, attachments, system/developer prompts, hook output, `<system-reminder>`-style blocks, and pasted huge logs (cap).
- **Redacts secrets before anything leaves the PC**: API keys/tokens (sk-…, ghp_…, xox…, AWS keys, JWTs, `Bearer …`, private key blocks, `password=`-style pairs, .env lines), email addresses other than nothing (replace with `[email]`), IP addresses (`[ip]`). Unit-test the redactor with a fixture of nasty strings.
- Splits into excerpts ≤ 2 KB with `{id (stable hash of tool+session+offset), tool, sessionId, at, project (working folder name), role, text}`. Full transcripts never leave the PC.
- Uploads batches to the server (`POST /api/import`, see 2) with a bearer token of a new scope `import` (create it with the existing token CLI). Retries with back-off; offline → keeps the cursor, tries next hour.
- First run: backfill the last 90 days; then incremental. `--dry-run` prints what would be sent (counts + 5 sample excerpts after redaction) and sends nothing. `--status` prints cursors and the last run.
- `install` subcommand registers an hourly Windows Task Scheduler task (runs only while the PC is on, hidden, no console window); `uninstall` removes it. Token and server URL live in the state folder (token file readable by the user only), never in the repo.

## 2. Server
- `POST /api/import` (bearer token, scope `import` only): stores excerpts in a table `import_excerpts` (dedupe on id AND on a hash of the normalized text, so re-import creates nothing), returns `{accepted, duplicates}`. Size limits per request.
- The `extract` job (agent runner) reads pending excerpts from the server (a small MCP or bearer API: claim/ack) instead of the inbox folder (keep the folder path working for tests). It groups excerpts by project/session and proposes projects, tasks and decisions **as suggestions** (review queue), each with a source ref (tool, session id, time). It never writes directly. Dedupe against existing nodes and earlier suggestions (approved, dismissed, pending).
- Settings → "Import" row: last import time, excerpts received, pending, proposed (contract + server; the web part may be a small read-only row).

## 3. Tests
- Importer: fixtures of real-shaped Codex and Claude jsonl (made-up content), cursor resume, rewritten file, redaction, 2 KB split, dedupe ids, dry-run output.
- Server: import endpoint (scope, dedupe, limits), extract with the fake CLI (excerpts → suggestions with sources, no duplicates on a second run).
- Lint, typecheck, unit tests pass. Do not break existing tests.

## Rules
- Do not push, deploy, or touch the VM. Do not run the importer against the real server; `--dry-run` on the real local history is fine and wanted (put the counts, not the text, in P6-NOTES).
- Commit per step with the repo's git identity (Gmail); no co-author or session trailers.
- When done, write a short report at the top of `docs/P6-NOTES.md`: commits, tests, dry-run counts, gaps.
