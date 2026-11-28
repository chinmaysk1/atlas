# P4 notes

## P4-mcp
Branch `p4-mcp` (from `p2-api`). Server side only; the Settings → MCP tokens screen comes after P2-web merges.

### What exists
- `POST /mcp`: MCP over Streamable HTTP, **stateless** (one server per request, JSON replies, no sessions). `GET /mcp` answers 405. Code: `apps/server/src/mcp/` (`http.ts` auth + transport, `tools.ts` the tools). Tools only call the core services.
- Auth: `Authorization: Bearer <token>` against the `tokens` table (SHA-256 hash, `last_used_at` stamped, revoked refused). The session cookie is never read on `/mcp`, and there is no CSRF or Origin check (not a browser surface). Wrong tokens count toward a lockout (20 in 15 min per client address, then 429); a missing header does not count.
- Scopes: `full` applies writes directly. `propose` turns every write into a pending suggestion (`op` + `reason` + `source`) that the user approves in the tray; approving runs the stored op through the same service. A propose token cannot `purge_node` or `resolve_suggestion` (error `forbidden`). Asset tools work for either scope. The token name is the actor in activity and revisions (`name` is unique among live tokens; `you` is reserved).
- REST (session + CSRF, under `/api`): `GET /tokens`, `POST /tokens {name, scope}` (the `secret` is returned once), `DELETE /tokens/:id` (revoke), `GET /mcp/setup` (snippets using `PUBLIC_ORIGIN`, else the request host).
- 26 tools. Read: `search`, `get_node`, `get_context`, `list_tasks`, `get_links`, `get_activity`, `list_suggestions`, `get_world`, `get_style_guide`. Write: `create_node`, `update_node`, `move_node`, `set_status`, `link`, `unlink`, `merge_nodes`, `delete_node`, `restore_node`, `purge_node(confirm: true)`, `bulk_apply`, `propose`, `resolve_suggestion`. Assets: `list_asset_jobs`, `claim_asset_job`, `submit_asset`, `fail_asset_job`.
- `get_context` marks current (open tasks, anything touched in the last 90 days) vs historical (done work, older notes and decisions).
- `bulk_apply` runs the suggestion-op union in one transaction (all or nothing; events only after commit). For a propose token it makes one suggestion per op.
- `purge_node` only works on already-trashed items and never on areas/districts/places (their addresses stay reserved). It leaves one `purge` activity row and cannot be undone.
- `submit_asset` writes `<DATA_DIR>/assets/<assetId>.glb` and `.png` and sets the place's `asset_id`. Nothing serves those files yet (P3/P5 decide how the map loads them). `get_style_guide` reads `packages/world/STYLE.md` (the Dockerfile now copies it into the runtime image).
- Infra: `infra/Caddyfile` sends `/mcp` through its own `reverse_proxy` with `flush_interval -1` (no buffering) and a 10 minute read timeout, and skips compression for it. **Not validated with `caddy validate`** (Docker was not running here): run it on the first deploy. The app's CSP only applies to pages, so it does not touch `/mcp`.

### Client setup (for the user)
1. In Atlas make a token (once the Settings screen exists; until then ask the overseer, who creates it with `POST /api/tokens`). Name it after the tool, for example `Claude Code` or `Codex`; scope `full` for interactive use. The secret is shown once.
2. Claude Code (PC):
   `claude mcp add --transport http atlas https://<atlas-host>:<port>/mcp --header "Authorization: Bearer <token>"`
   Then `claude mcp list` should show `atlas` connected.
3. Codex (PC): put this in `~/.codex/config.toml`, and set the variable in the shell Codex starts from (Windows: `setx ATLAS_MCP_TOKEN "<token>"`, then open a new terminal):
   ```toml
   [mcp_servers.atlas]
   url = "https://<atlas-host>:<port>/mcp"
   bearer_token_env_var = "ATLAS_MCP_TOKEN"
   ```
4. Gate check (PLAN §10): ask either agent "What's open for Spotter?" (it should call `get_context` and cite ids), then "Delete the note X and restore it". Activity should show both rows as that token's name.
- Scheduled runs (agent runner on the VM) use a `propose` token over the Docker network.

### Tests
`pnpm --filter @atlas/server test`: `test/mcp.test.ts` (14 tests): SDK client against the in-process server for tool listing, every tool, token auth (missing/wrong/revoked/cookie-only, hash only stored, lockout), propose scope and approval, delete+restore actor, atomic `bulk_apply`, events on the shared bus, asset jobs, token REST.

### Open
- Settings → MCP tokens UI (web), after P2-web merges. Suggestion tray should render the new op kinds by `title`.
- If Claude Code probes OAuth discovery on a 401, it falls back to the configured header; no `/.well-known` routes exist (they 404).
