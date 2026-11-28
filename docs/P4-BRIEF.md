# P4 MCP: brief (overseer, 2026-11-27)

The server side starts early, in parallel with P2-web, on top of the P2-api services. The web part (Settings → MCP tokens) comes after P2-web merges. Read PLAN.md §1a, §7, §9, `docs/P2-NOTES.md` (P2-api) and `packages/core/src/api/contract.ts`.

**Gate (PLAN §10, needs the user later).** From real Codex and Claude Code on the PC, against the deployed server:
- "What's open for Spotter?" answers with sources.
- Asking an agent to delete + restore a note works and is logged as that token's actor.

## Agent P4-mcp (Sonnet medium). `~/atlas`, branch `p4-mcp` from `p2-api`
- **MCP endpoint.** `/mcp` on the existing server, Streamable HTTP via `@modelcontextprotocol/sdk` (stateless or session mode; pick the simplest one that works with both Claude Code and Codex). It uses ONLY `packages/core` services, never SQL directly.
- **Auth.** `Authorization: Bearer <token>`, checked against the `tokens` table (hashed, `last_used` updated, revoked tokens refused). Session cookies are not accepted on `/mcp`. Rate-limit failed tokens.
  - Scope `full`: writes apply directly.
  - Scope `propose`: every write becomes a suggestion (`op_json` + reason) that the user approves in the tray. Approving it applies the op through the same service.
  - The token name is the actor in activity and revisions.
- **Token management REST** (session auth + CSRF). Add to the contract, backward compatible:
  - `GET /tokens`, `POST /tokens {name, scope}` (returns the raw token ONCE), `DELETE /tokens/:id` (revoke).
  - `GET /mcp/setup`: copy-ready snippets.
    - Claude Code: `claude mcp add --transport http atlas <origin>/mcp --header "Authorization: Bearer <token>"`
    - Codex: `[mcp_servers.atlas]` with `url` and `bearer_token_env_var`.
- **Tools (PLAN §7).**
  - Read: `search`, `get_node`, `get_context` (goal, open tasks, recent notes/decisions, links, sources; current vs historical), `list_tasks`, `get_links`, `get_activity`, `list_suggestions`, `get_world`, `get_style_guide` (serves `packages/world/STYLE.md`).
  - Write: `create_node`, `update_node`, `move_node`, `set_status`, `link`, `unlink`, `merge_nodes`, `delete_node`, `restore_node`, `purge_node(confirm: true)`, `bulk_apply` (one transaction), `propose`, `resolve_suggestion`.
  - Assets: `list_asset_jobs`, `claim_asset_job`, `submit_asset`, `fail_asset_job`.
  - Results are small and source-backed, with breadcrumbs.
  - Tool descriptions tell agents to apply what the user asked and to `propose` anything they discovered on their own.
- **Contract tests (Vitest).** An SDK MCP client against the in-process server, covering:
  - list tools, and every tool's happy path;
  - scope enforcement (propose → suggestion, approve applies);
  - revoked/invalid token refused;
  - delete + restore logged with the token actor;
  - `bulk_apply` all-or-nothing;
  - SSE events still fire for MCP writes.
- **Infra.** Make sure Caddy proxies `/mcp` with streaming (no buffering) and that the CSP and Origin checks don't block it. Don't deploy; the overseer deploys.
- Write a short "P4-mcp" section in `docs/P4-NOTES.md`, including exact client setup steps for the user.

## Rules
- Small commits on `p4-mcp` with the repo-local Gmail identity. NO co-author or session trailers. Don't push.
- Public repo: no IPs, hosts, secrets or `docs/private/`. Don't touch the VM.
- Don't edit `apps/web` (P2-web owns it until it merges).
- Use the default e2e ports. P2-web uses 4174 + `ATLAS_E2E_*`. Never kill processes you didn't start, and stop yours before finishing.
- `pnpm lint`, `pnpm -r typecheck`, all tests and `pnpm e2e` must pass.
- If a usage limit hits, commit what works and note the resume point in `docs/P4-NOTES.md`.
- Final report ≤ 200 words.
