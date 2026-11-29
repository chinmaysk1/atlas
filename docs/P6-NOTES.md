# P6 importer and seed

## Resume point

Step 1 is built. Next is the server import queue, extraction job, and Settings row.

## Step 1 · Windows importer

- Inspected the local Codex and Claude JSONL record shapes read-only. The importer selects typed user and assistant text, discards oversized messages and tool or metadata records, and redacts before splitting into UTF-8 excerpts.
- The first real-history dry run read 226 files and selected 3,430 excerpts (835 Codex, 2,595 Claude), with five samples and zero read errors. Only counts were retained here.
- The importer builds with the existing toolchain and its four fixture tests passed. The sandbox account cannot execute the NVM Node installation, so local checks use the Node runtime bundled with VS Code. No package downloads were needed.
- Windows Task Scheduler registration and credential ACL changes are left for the live installation. Only the read-only CLI was run against the real history.
