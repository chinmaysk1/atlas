# P5 Agent runner: brief (overseer, 2026-11-28)

P1–P3 and P4's server side are on `main` and live. P5 adds the container on the VM that runs the user's Claude Code + Codex CLIs on a schedule, talking to Atlas only through MCP. Read PLAN.md §1a/§1b, §7, §8, §9, §11, `docs/P4-NOTES.md` (tools, scopes, client setup), `docs/P3-NOTES.md` (placeholders, asset jobs, the glb route), `packages/world/STYLE.md` + `CONTRACT.md` + the kit sources (how models are built from code), and `docs/private/HOST.md` (VM facts, the Canvas keepalive; never commit any of it).

**Gate (PLAN §10).**
- A placeholder (e.g. "Spicy miso ramen recipe" → Kitchen) becomes a custom model on the next `assets` run, and it swaps in live.
- Canvas assignments arrive as suggestions under Academics → Cal Poly.
- Everything runs on the VM within budget, with limits respected.

## Agent P5-runner (Opus medium). `~/atlas`, branch `p5-runner` from `main`
- **`apps/agent-runner`:** a container (Node 22 + Claude Code CLI + Codex CLI, ARM64) with a small scheduler (node-cron or supercronic) and one job runner: one job at a time, a lock, a nightly cap, and exponential back-off when a CLI prints a usage-limit message. Logs go to stdout plus a small status file that `/api/health`-style tooling can read.
- **Auth, prepared and documented, NOT performed** (the overseer runs the logins with the user):
  - Claude Code via `claude setup-token` → `CLAUDE_CODE_OAUTH_TOKEN` in `infra/.env` on the VM.
  - Codex via device auth → `auth.json` in a named volume.
  - MCP: a `propose`-scope token for jobs, plus one that may submit assets. Add a tiny server CLI to mint tokens inside the server container (`node … create-token --name runner --scope propose`), so no browser is needed.
  - The runner reaches `http://server:3000/mcp` on the compose network, never the public URL.
- **Jobs** (each a script plus a prompt file; the CLI is driven non-interactively with an MCP config that only allows the `atlas` server):
  - `assets` (every 30 min if jobs are queued):
    - claim a job and build a glb from code shapes in the house style (reuse the kit build pipeline in `packages/world`);
    - render a preview PNG (headless; choose something that works on ARM without a GPU, and say what);
    - self-check against STYLE.md (budget, palette, scale), then `submit_asset`;
    - 2 attempts, then `fail_asset_job` (the placeholder stays).
  - `links` (nightly): propose links/merges for recently changed nodes, with reasons.
  - `canvas` (every 6 h): read upcoming assignments and announcements using the existing Canvas keepalive cookies on the VM (see HOST.md; read-only mount) and propose tasks under Academics → Cal Poly. No duplicates (match on the Canvas id in `sources`).
  - `extract` (when imports arrive): turn uploaded chat excerpts (`sources`, from the P6 importer) into proposed projects/tasks/decisions with source refs. Build the job now against fixture excerpts. The importer itself is P6.
  - Scheduled runs only ever PROPOSE (a propose token).
- **Compose:** add the `agent-runner` service to `infra/` with memory/CPU limits so Atlas stays ≤ 2.5 GB RAM total. No published ports. Volumes for CLI state.
- **Tests:**
  - every job against a FAKE CLI (a script that replays canned tool calls) and the in-process server;
  - lock/cap/back-off logic;
  - asset build + self-check on one sample spec offline;
  - `pnpm lint`, `pnpm -r typecheck`, all tests and `pnpm e2e` must pass.
  - Real CLI runs happen after deploy and login.
- Write a "P5" section in `docs/P5-NOTES.md`: exact login steps for the overseer, which commands to run on the VM, how to trigger each job by hand, and the status file.

## Rules
- Small commits on `p5-runner` with the repo-local Gmail identity. NO co-author or session trailers. Don't push, don't deploy, don't touch the VM (the overseer deploys and does the logins).
- Public repo: no IPs, hosts, secrets, cookie paths or `docs/private/` content.
- Default e2e ports. Never kill processes you didn't start, and stop yours before finishing.
- If a usage limit hits, commit what works and note the resume point in `docs/P5-NOTES.md`.
- Final report ≤ 200 words.
