# P5 notes

## P5
Branch `p5-runner` (from `main` at 8b6f2c1). The agent runner is built and tested against a fake CLI; real logins, deploy and real CLI runs are the overseer's (steps below).

### Resume point
**2026-11-28: Claude Code only.** The user's org does not allow Codex, so it is never logged in. Compose sets `RUNNER_CLI_<JOB>=claude` for all four jobs (override in `.env`, e.g. `claude,codex`, to bring Codex back). Step 4 below is skipped. A login failure no longer counts against the daily cap.

Nothing half-done. Next: overseer merge + deploy, mint the token, the two logins, then the hand-triggered gate runs (section "Gate").

### What exists
- **`apps/agent-runner`** (Node 22, TypeScript via tsx). `src/main.ts`: `daemon` (the container's process), `run <job> [--force]`, `status`, `health`. Bins on the container PATH: `atlas-runner`, `atlas-asset`.
- **Scheduler** (`src/scheduler.ts`): one tick a minute; due jobs run one after another in this order: `assets` every 30 min, `canvas` every 6 h, `extract` every 15 min, `links` nightly at 03:30 (container TZ, default America/Los_Angeles). `assets` and `extract` only start a CLI when there is work (queued asset jobs / files in the inbox). A run that ended `limited` or `error` is retried after an hour at most.
- **Limits** (`src/runner.ts`, `src/limits.ts`):
  - One job at a time: `/state/job.lock` (exclusive create), shared by the daemon and manual runs; a lock from a dead process or older than the job timeout + 10 min is taken over. A second job is `skipped`.
  - Daily cap: `RUNNER_DAILY_CAP` CLI runs per day (default 12), counted per CLI start (an asset attempt, a canvas run...), reset at local midnight (`RUNNER_CAP_RESET_HOUR` shifts it). When it is used up, jobs end `limited`.
  - Back-off per CLI: the CLI's output is matched for usage-limit messages ("Claude AI usage limit reached|<epoch>", "5-hour limit reached ∙ resets 3pm", "You've hit your usage limit … try again in 2 hours", 429 / rate limit on a failed exit). The CLI then rests until the stated reset + 5 min, else 30 min doubling per consecutive hit up to 8 h. Login problems ("Not logged in · Please run /login", Codex "401 Unauthorized") rest that CLI 2 h. A clean run clears its strikes. While one CLI rests, the job uses the next one in its order (`RUNNER_CLI_<JOB>`; defaults: assets claude,codex; canvas codex,claude; extract claude,codex; links codex,claude). If none can run, the job ends `limited` before claiming any work.
  - Job timeout `RUNNER_JOB_TIMEOUT_MIN` (25): the CLI gets SIGTERM, then SIGKILL.
- **CLIs, non-interactive, atlas MCP only:**
  - Claude Code: `claude -p --output-format text --mcp-config <dir>/.mcp-atlas.json --strict-mcp-config --permission-mode dontAsk --no-session-persistence --allowedTools <list> [--add-dir <kit>]`, prompt on stdin. The MCP file only has `atlas` (`http://server:3000/mcp`, header `Bearer ${ATLAS_MCP_TOKEN}`, expanded from the environment, so the secret is never on disk). Auth: `CLAUDE_CODE_OAUTH_TOKEN`.
  - Codex: `codex exec --skip-git-repo-check --cd <dir> --sandbox <mode> -`, prompt on stdin. Before each Codex run the runner rewrites `$CODEX_HOME/config.toml` with only `[mcp_servers.atlas]` (`bearer_token_env_var = "ATLAS_MCP_TOKEN"`) and `approval_policy = "never"`. Auth: `auth.json` in the same folder (volume).
  - Allowed tools: propose-only jobs get read tools + `propose`/`create_node`/`link`/`merge_nodes` (all become suggestions with a propose token; Codex runs read-only). The asset job gets Read/Write/Edit/Glob/Grep, `Bash(atlas-asset:*)` and four read tools.
- **Jobs** (script + prompt in `prompts/`):
  - `assets`: releases any stale claim of its own (`release_asset_job`), lists queued jobs (none → idle, no CLI), checks a CLI can run, claims one, prepares a work folder (`job.json`, `STYLE.md`, `example-model.ts` = the ramen kitchen fixture, a starter `model.ts`), and asks the CLI to write `model.ts` with `@atlas/world/kit`, run `atlas-asset check` until it passes, look at `preview.png` and write `selfcheck.json` (STYLE.md §8, ten items, all yes). The runner then rebuilds and re-checks in a child process (agent code never runs inside the runner) and calls `submit_asset`. A failed attempt → `fail_asset_job` with the reasons; the server re-queues the first failure, so the same run re-claims it and tries once more with the failure in the prompt; the second failure leaves the job `failed` and the placeholder in place. A usage limit mid-attempt → `release_asset_job` (the attempt is not spent). Up to `RUNNER_ASSETS_PER_RUN` (2) jobs per run.
  - `links`: activity since the last good run (not the runner's own), up to 40 changed items → the CLI proposes links/merges with reasons (≤ 10, skipping pending or dismissed ones). Nothing changed → idle.
  - `canvas`: reads `/api/v1/planner/items` (next `CANVAS_DAYS_AHEAD`=14 days, paginated) and announcements of active courses (last 7 days) with the keepalive's cookies (only those for the Canvas host; the file is mounted read-only and never written). Drops submitted items, refs already handed to an agent (`canvasSeen` in the status file) and anything `find_sources` knows (items with that Canvas id in `sources`, and suggestions in any state, so a dismissed one is never re-proposed). The CLI then proposes tasks under the matching course place in Academics → Cal Poly, else Cal Poly itself, with `sources: [{tool: "canvas", sessionId: "<type>:<id>", url}]` and `source: "canvas:<type>:<id>"`. An expired session → `error` "the Canvas session expired…" with no CLI run.
  - `extract`: until the P6 importer exists, excerpts arrive as JSON files in `/state/imports/` (format in `src/jobs/extract.ts`; fixture `fixtures/imports/excerpts.json`). Up to 40 excerpts per run, grouped by session, plus what `find_sources` says those sessions already produced; the CLI proposes projects/tasks/decisions with `sources` + `source` = `<tool>:<session id>`. Done files move to `imports/done/` (unreadable ones to `imports/failed/`). P6 can drop files there, or swap the reader for an MCP tool.
- **Preview renderer: a pure-TypeScript software rasterizer** (`src/asset/render.ts`) writing PNG with pngjs. Z-buffer, perspective-correct per-pixel lighting (hemisphere sky/ground + sun from behind-left, as in CONTRACT.md), a 1024² sun shadow map with 3x3 PCF, the ground plane ray-cast per pixel with haze, Khronos neutral tone mapping, 2x supersampling. Two views in one 1280x480 PNG: district (45° tilt) and close-up. Why: no GPU and no browser on the ARM VM; headless Chromium + SwiftShader would add hundreds of MB to the image and RAM; this needs nothing native and renders a 15k-triangle model in ~1.5 s. Limits: Day look only (no Night pass), no environment-map sheen on glass, two-sided lighting (inside-out faces are caught by the self-check instead).
- **Self-check** (`src/asset/check.ts`), run on the glb read back from bytes (exactly what is submitted): material names from the contract; opaque only; ≤ 15k triangles; ≤ 14 draw calls; footprint inside the place's reserved circle (2 x `spec.footprintM`, placeholder 32 m → 64 m); height 3-40 m; origin at the footprint centre (±15 %); lowest point at y ≈ 0; ≥ 70 % of the built surface (not ground or plants) white/offwhite/glass/window-lit/roof/tile (warn below 80 %); accent/secondary/curb-red ≤ 8 %; warnings for no glazing, lit glazing outside 5-50 %, inward normals > 3 %, a model under 35 % of its spot. Calibrated on the kit: library, shop-front pass; market-hall/ring-campus fail on size (they are landmarks). Plus the agent's own STYLE.md §8 review (`selfcheck.json`).
- **Server additions** (contract changes):
  - `createNodeInput.sources` (≤ 10 `{tool, sessionId?, path?, excerpt?, url?}`), stored in `sources` when the node is created (directly or when its suggestion is approved).
  - MCP `find_sources(refs)` (`<tool>:<sessionId>` → matching items and suggestions in any state) and `release_asset_job(job_id)` (back to the queue, attempt not counted). Services `sources.find`, `assets.release`.
  - New asset jobs carry `spec.footprintM` (the place's reserved radius).
  - **Token CLI** `apps/server/src/cli.ts`: `create-token --name <n> [--scope propose|full]` (the secret is the only stdout line), `list-tokens`, `revoke-token <name|id>`.
- **World:** `@atlas/world/glb` (`toGlb`, the kit export pipeline, now shared by `scripts/export.ts`) and `@atlas/world/kit` (every helper in one import). gltf-transform + meshoptimizer moved to world's dependencies. Kit glbs re-export byte-identical.
- **Compose** (`infra/docker-compose.yml`): service `agent-runner` (image `infra/agent-runner.Dockerfile`: node:22-slim + Claude Code 2.1.332 + Codex 0.172.0, both pinned by build args; both ship linux-arm64). No published ports. Network `agents` (server + runner only, with internet egress; postgres is not on it). Volumes `runner_state` → `/state`, `runner_home` → `/home/node` (Codex `auth.json`). `mem_limit`/`memswap_limit` 800m, `cpus` 1.0, `pids_limit` 512, `init: true`, healthcheck on the status file heartbeat. Atlas total: caddy 128m + server 768m + postgres 768m + runner 800m = 2464m (≤ 2.5 GB). New root `.dockerignore` (node_modules, .git, docs/private, .work…). `deploy.sh` also skips `.work`.
- **Status file** `/state/status.json` (volume `atlas_runner_state`): `daemon` {pid, startedAt, heartbeatAt}, `running` {job, cli, startedAt}, `cap` {day, used, limit}, `backoff` {claude|codex: {until, strikes, reason}}, `jobs.<name>` {lastStartedAt, lastFinishedAt, result ok|idle|skipped|limited|error, message, durationMs, cliRuns, lastOkAt}, `canvasSeen`. `atlas-runner status` prints it readably; `atlas-runner health` exits 0 while the heartbeat is < 5 min old. Logs: JSON lines on stdout (`docker compose logs agent-runner`), including each CLI's output lines prefixed `claude>` / `codex>`.

### Overseer: deploy, token, logins (in this order)
All commands run on the VM in `~/atlas/infra` unless marked PC. `dc` = `docker compose -p atlas`.

1. **Deploy** (PC): `bash infra/deploy.sh`. The first ARM build of `agent-runner` downloads both CLIs (a few minutes). It starts idle (no token yet) and logs that the token is missing.
2. **Mint the runner token** inside the server container and store it in `.env` without printing it:
   ```sh
   tok=$(docker compose -p atlas exec -T server node_modules/.bin/tsx src/cli.ts create-token --name runner --scope propose) \
     && { grep -v '^ATLAS_RUNNER_TOKEN=' .env > .env.tmp; echo "ATLAS_RUNNER_TOKEN=$tok" >> .env.tmp; mv .env.tmp .env; chmod 600 .env; }; unset tok
   ```
   (`list-tokens` shows it; `revoke-token runner` undoes it. The propose token can also submit assets: asset tools work for any scope.)
3. **Claude Code login** (with the user): on the PC, where the user is signed in to Claude, run `claude setup-token`; the user approves in the browser; it prints a long-lived token (`sk-ant-oat…`). Put it in the VM's `.env` without echoing it, from the PC:
   ```sh
   # paste the token, then Enter, then Ctrl-D
   ssh <vm> 'cd ~/atlas/infra && read -r t && { grep -v "^CLAUDE_CODE_OAUTH_TOKEN=" .env > .env.tmp; echo "CLAUDE_CODE_OAUTH_TOKEN=$t" >> .env.tmp; mv .env.tmp .env; chmod 600 .env; }'
   ```
4. **Codex login** (with the user), device auth, inside the container (writes `/home/node/.codex/auth.json` on the `runner_home` volume):
   ```sh
   dc up -d agent-runner
   dc exec -it agent-runner codex login --device-auth
   ```
   It prints a URL and a one-time code; the user opens the URL (phone or PC), signs in with ChatGPT and enters the code. Fallback: copy the PC's `~/.codex/auth.json` in: `dc exec -T agent-runner sh -c 'cat > ~/.codex/auth.json && chmod 600 ~/.codex/auth.json' < auth.json` (then delete the copy on the VM).
5. **Canvas**: add to `.env` `CANVAS_BASE_URL=<the school's Canvas URL>` and `CANVAS_COOKIES_HOST_FILE=<absolute path of the keepalive's cookies.json>` (both in `docs/private/HOST.md` terms; never commit them). The file is bind-mounted read-only at `/canvas/cookies.json`. Check once that the keepalive rewrites the file in place (`ls -i cookies.json` before and after a keepalive run: same inode). If it replaces the file instead, the single-file mount goes stale; then mount the keepalive's folder at `/canvas` (its `.env` would become readable inside the runner, so prefer fixing the write).
6. **Apply** `.env`: `dc up -d agent-runner` (recreates it with the new environment).
7. **Check**: `dc exec agent-runner atlas-runner status`; `dc logs --tail 50 agent-runner`; quick CLI smoke tests (each uses a little of the user's quota): `dc exec agent-runner sh -c 'echo "Reply with OK" | claude -p'` and `dc exec agent-runner sh -c 'echo "Reply with OK" | codex exec --skip-git-repo-check -'`.
8. **If Codex shell commands fail in the container** (its Landlock/seccomp sandbox is not available under Docker's default profile), set `RUNNER_CODEX_SANDBOX=danger-full-access` in `.env` and `dc up -d agent-runner` (the container itself is the sandbox: no ports, propose token, no host mounts except the read-only cookie file). Only the asset job runs shell commands.

### Trigger a job by hand
`dc exec agent-runner atlas-runner run <assets|canvas|links|extract>`; add `--force` to ignore the daily cap and clear the back-off for this run (a real limit message still backs off again). The lock still applies (a scheduled job running → `skipped`). Output: `<job>: <result>: <message>`. Work folders (prompts, model.ts, preview.png, check.json, selfcheck.json) are under `/app/apps/agent-runner/.work/<job>/` inside the container until it is recreated.

To switch jobs off: `RUNNER_DISABLE=canvas,links` in `.env`. Other knobs: `RUNNER_DAILY_CAP`, `RUNNER_TZ`, `RUNNER_LINKS_AT`, `RUNNER_ASSETS_EVERY_MIN`, `RUNNER_CANVAS_EVERY_HOURS`, `RUNNER_CLI_<JOB>`, `RUNNER_CLAUDE_MODEL`, `RUNNER_CODEX_MODEL` (all in `src/config.ts`; add them to the compose `environment` block when needed).

### Gate (PLAN §10)
1. In Atlas, add "Spicy miso ramen recipe" → Kitchen place with the placeholder. `dc exec agent-runner atlas-runner run assets` → `assets: ok: built Kitchen`; the model swaps in live (the `place` event). The glb and preview are in the data volume (`/data/assets/<id>.glb|png`).
2. `dc exec agent-runner atlas-runner run canvas` → `N of N new Canvas items proposed`; the suggestions sit in the tray under Academics → Cal Poly. A second run → `nothing new`.
3. `docker stats --no-stream` with everything up: the Atlas containers stay within their limits.

### Tests
- `pnpm --filter @atlas/agent-runner test` (32): `limits.test.ts` (limit messages incl. the real not-logged-in texts, reset parsing, back-off, cap day, lock, schedule, runner fallback/cap/back-off/lock with the fake CLI, CLI args), `asset.test.ts` (ramen kitchen builds + passes offline; broken specs fail with reasons; throwing model in the child; self-review rules), `jobs.test.ts` (every job against the in-process server with `test/fake-cli.mjs`: placeholder → model swapped in; two failures → failed + placeholder stays; missing self-review; usage limit releases the claim; stale claim; canvas dedupe incl. approved/dismissed; extract with fixtures; links as suggestions), `canvas.test.ts` (cookies per host, `while(1);`, pagination, expired session). Its embedded Postgres uses port 54331.
- Server: `test/mcp.test.ts` + 2 tests (sources/find_sources, release), `test/cli.test.ts` (token CLI).
- The image builds (`docker build -f infra/agent-runner.Dockerfile ..`, amd64 here); inside it both CLIs start, `codex exec`/`claude -p` flags match the pinned versions, and `atlas-asset check` passes on the fixture. Not yet built on ARM (first deploy does that).

### Open
- Real CLI runs only after the logins: the prompts are untested against real models. Watch the first `assets` run's `.work` folder (preview.png, selfcheck.json).
- Codex sandbox under Docker: see step 8.
- The Canvas cookie mount depends on how the keepalive writes the file (step 5).
- `extract` reads an inbox folder until P6 defines the import path (or an MCP tool such as `list_imports`).
- The preview has no Night view; STYLE.md §8 asks for Day and Night. The agent judges Night from the materials (window-lit share is checked).

## P5 fixes (branch `p5-fixes`)
- **Tools rule (assets):** `prompts/assets.md` has a "Tools" section: files only via Write/Edit (no heredocs/redirects), the only shell command is a bare `atlas-asset check`, a denied command is not a reason to stop, `preview.png` is read with Read. A retry after a missing `selfcheck.json` (or denied-permission output) repeats this as a hint (`TOOLS_HINT` in `src/jobs/assets.ts`). `Bash(atlas-asset check)` is allowed next to the prefix rule; Bash is not widened.
- **Model tiers (`src/tiers.ts`):** `RUNNER_MODEL_LIGHT/MEDIUM/HIGH` (default haiku/sonnet/opus aliases); `RUNNER_CLAUDE_MODEL` still overrides all. assets: high; extract: medium, high at >= 20 excerpts; links: medium, light at <= 3 items, high at >= 25; canvas: light, medium at > 8 items. A previous run that ended `error` goes one tier up (max high). The tier+model is logged on "starting claude", stored as `jobs.<name>.model` (e.g. `high:opus`) and shown by `atlas-runner status`. Codex is unchanged.
