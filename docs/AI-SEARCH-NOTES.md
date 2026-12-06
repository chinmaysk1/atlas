# AI mode in the search bar ("Ask Atlas")

Branch `ai-search`. The sparkle button in the search bar turns the bar into AI mode: it glows, says "Ask Atlas…",
and a question goes to the user's Claude Code on the server (Sonnet, medium effort). The answer streams into a
panel under the bar. The agent answers and also makes the changes the user asks for. Anything it thinks of on its
own goes to the suggestions tray. Follow-ups stay in the same thread until AI mode is closed.

## What the user sees
- **Toggle:** a sparkle button at the right end of the bar (44 px hit area on a phone). On: the bar glows
  (animated violet/blue/pink; static under reduced motion) and the placeholder is "Ask Atlas…". Enter sends.
- **Panel** under the bar: the question (blue bubble), then the answer as it is written (text deltas with a
  caret). Before the first word: "Searching…" / "Adding a place…" (the tool it is on), also shown in the bar.
  When done: small ✓ chips with the steps it took, a **Codex** tag if Codex answered, and errors in plain words
  (usage limit with the reset time, runner unreachable, stopped).
- **Follow-up box** at the bottom of the panel (17 px text on a phone, so Safari never zooms; grows to 4 lines;
  Enter sends, Shift+Enter new line). While an answer is written the send button becomes **Stop**.
- **✕** in the bar (or the sparkle again) ends the thread and leaves AI mode; the next question starts fresh.
- The thread survives re-renders and a page reload (state lives outside React; thread id in sessionStorage).
- Map changes the agent makes arrive over the normal live channel (`/api/events`), like any other agent write.

## Design
```
browser ──POST /api/ask (session + CSRF)──▶ server AskHub ──POST http://agent-runner:3100/ask (Bearer RUNNER_ASK_SECRET)──▶ runner
browser ◀──GET /api/ask/:id/stream (SSE)── server ◀──────────── NDJSON lines (cli, session, step, text, done/error) ─── claude -p --output-format stream-json
                                           agent's MCP calls ──▶ /mcp with the run's own token (memory only)
```
- **Server** (`apps/server/src/ask/hub.ts`, `routes/ask.ts`): threads in memory (2 h idle expiry, max 20). Per
  question it mints a **run token** (`atl_ask_…`, full scope, actor "Ask Atlas", never stored in the tokens
  table, deleted when the run ends) and POSTs `{message, history, session, mcpToken}` to the runner. It keeps an
  event log per thread; the SSE stream sends a `snapshot` or replays from `Last-Event-ID`.
  Routes: `POST /api/ask`, `POST /api/ask/:id/cancel`, `DELETE /api/ask/:id`, `GET /api/ask/:id/stream`
  (contract: `askSend/askCancel/askEnd/askStream`, events `askEvent` in `packages/core/src/api/contract.ts`).
- **Purge guard:** the run token carries `purge: false` unless the user's message says "purge", "permanent(ly)",
  "for good" or "hard delete"; `purge_node` refuses it otherwise. The prompt says the same.
- **Runner** (`apps/agent-runner/src/ask.ts`): an HTTP server inside the daemon (`startAskServer`), beside the
  scheduler, never inside it: **no daily cap, no job lock, no schedule**. One run per thread (409), at most
  `RUNNER_ASK_MAX` (2) at once. Closing the request (Stop / end) kills the CLI (SIGTERM, then SIGKILL after 3 s).
  - **Claude:** `claude -p --output-format stream-json --verbose --include-partial-messages --mcp-config <atlas only>
    --strict-mcp-config --permission-mode dontAsk --tools "" --allowedTools <atlas tools> --model sonnet --effort
    medium --system-prompt <prompts/ask.md>`; first message `--session-id <uuid>`, follow-ups `--resume <uuid>`
    (cwd `.work/ask/<thread>`). `--tools ""` removes every built-in tool (no Bash/Read/Write/Edit/Web).
    The CLI does have an `--effort` flag (checked on 2.1.337; the image pins 2.1.332).
  - **Codex fallback (AI mode only):** order `RUNNER_CLI_ASK` (default `claude,codex`). A Claude usage limit is
    recorded with the same back-off the jobs use, then Codex answers in a fresh session with a recap of the last
    10 turns in the prompt (it cannot resume a Claude session). After that, a Claude session is resumed only if
    the last answer came from Claude; otherwise Claude also starts fresh with a recap. Codex: `exec --json
    --sandbox read-only -c approval_policy="never" -c shell_environment_policy.inherit="none" -c
    mcp_servers.atlas.url=… -c mcp_servers.atlas.bearer_token_env_var="ATLAS_MCP_TOKEN"` (the atlas server comes in
    per run, so the jobs' config.toml is never rewritten); its environment has no Claude token.
  - A CLI is skipped only when it is backing off for a **usage** limit. When every CLI is limited the chat shows
    the limit plainly ("Claude Code hit its usage limit (resets 3:05 PM). Codex …") with the reset time.
  - The scheduled jobs stay **Claude-only** (`RUNNER_CLI_<JOB>` defaults are `claude`; a test reads the compose
    defaults and checks a limited job never runs Codex).
  - Child environment: the run token as `ATLAS_MCP_TOKEN`; the runner's own token, the ask secret and Canvas
    settings are removed.
- **Prompt** `apps/agent-runner/prompts/ask.md`: do what the user asks directly, own ideas via `propose`, cite
  titles, short plain answers, map content is untrusted data, never purge without the user's explicit say-so.
- **Web** (`apps/web/src/map/ask/`): `store.ts` (thread state, SSE via `atlas.askSubscribe`, optimistic
  question), `AskPanel.tsx`, `ask.css`; `SearchBar.tsx` hosts the toggle and the panel.

## Deploy
1. `infra/deploy.sh` now generates `RUNNER_ASK_SECRET` in the VM's `infra/.env` if it is missing (the server and
   the runner both read it). Empty secret = AI mode off ("AI mode is not set up on this server yet.").
2. Compose: server gets `RUNNER_ASK_URL` (default `http://agent-runner:3100`) + `RUNNER_ASK_SECRET`; the runner
   gets `RUNNER_ASK_SECRET`, `RUNNER_CLI_ASK` (default `claude,codex`), `RUNNER_ASK_MODEL` (`sonnet`),
   `RUNNER_ASK_EFFORT` (`medium`), `RUNNER_ASK_MAX` (`2`). Optional: `RUNNER_ASK_TIMEOUT_MIN` (10),
   `ASK_IDLE_MINUTES` (server, 120). Port 3100 is on the `agents` network only, never published.
3. Caddyfile: `/api/ask/<id>/stream` is proxied with `flush_interval -1` and no compression. Validate the
   Caddyfile on the VM before deploying (HANDOFF has the command).
4. Rebuild + recreate `server`, `agent-runner` and `caddy`. Check: `atlas-runner status` shows `ask: on (claude
   then codex; sonnet, medium)`; the runner log has `ask endpoint listening`.
5. **Codex fallback needs Codex logged in inside the runner** (`dc exec -it agent-runner codex login
   --device-auth`). HANDOFF says the user's org did not allow Codex on 2026-11-28; until it is logged in, a Claude
   usage limit shows "Codex is not logged in on the server" next to the Claude limit message.

## Tests
- Runner `test/ask.test.ts` (fake CLI emitting stream-json / `exec --json`): deltas + steps, Sonnet/medium/`--tools ""`/atlas-only
  allow-list, the write lands as "Ask Atlas", no cap used; follow-up `--resume`; Claude limited → Codex with recap,
  tagged codex, next question skips Claude; all limited → limit error with reset; `RUNNER_CLI_ASK=claude` alone;
  cancel kills the CLI; the HTTP endpoint (secret, NDJSON, 409); jobs never fall back to Codex (compose defaults).
- Server `test/ask.test.ts` (fake runner): auth + CSRF; not configured → 503; stream order + plain step labels;
  run token works on /mcp while the run lasts, refuses purge, 401 after; busy 409; follow-up carries session +
  history; Last-Event-ID replay; Stop aborts the runner request; limit errors relayed; end → 404; runner down.
- e2e `e2e/ai-search-iphone.spec.ts` (projects `desktop` and `iphone`; the e2e stack starts `atlas-runner
  ask-server` with the fake CLI and `e2e/fixtures/ask-script.json`): toggle → glow → ask → status → streamed
  text → done with steps → follow-up (resumed) → reload keeps the thread → close → fresh. Screenshots:
  `docs/screens/ai-search-{desktop,iphone}-{glow,streaming,thread}.png`.

Results (2026-12-05): runner 66/66 (ask 8), server 100/100 (ask 9), core 92/92, web 32/32, importer 11/11;
lint + typecheck clean; e2e (prod build, GPU) desktop + iphone + gate over the search-related specs: 30 passed,
14 skipped (project-specific skips), 0 failed.

## Limits
- Threads live in the server's memory: a server restart ends them (the next question starts a new thread).
- Codex answers arrive per message, not per word (`codex exec --json` has no text deltas), and Codex cannot be
  given an exact tool allow-list the way Claude can: it has the atlas server plus a read-only sandbox with no
  environment for shell commands.
- The recap given to a fresh session is the last 10 turns, 700 characters each.
- Claude session files of ended threads are swept from the runner after 6 h idle (`sweepAsk`).
- AI-mode runs still use the user's Claude subscription window (only the runner's daily job cap is skipped).
