# agent-runner

The container on the VM that runs the user's Claude Code and Codex CLIs on a schedule. It talks to Atlas
only through MCP (`http://server:3000/mcp` on the compose network) with a `propose`-scope token, so
everything it does lands in the review tray (custom models go through the asset-job tools).

- `src/main.ts`: `daemon` (scheduler), `run <job> [--force]`, `status`, `health`.
- `src/runner.ts`: one job at a time (lock file), daily cap on CLI runs, per-CLI exponential back-off on
  usage-limit messages, status file.
- `src/jobs/`: `assets`, `links`, `canvas`, `extract`; prompts in `prompts/`.
- `src/asset/`: custom model build (kit export), software preview renderer, STYLE.md self-check;
  `bin/atlas-asset check` is the same tool the asset agent runs.
- Tests: `pnpm --filter @atlas/agent-runner test` (fake CLI in `test/fake-cli.mjs`).

Login, run and trigger steps: `docs/P5-NOTES.md`.
