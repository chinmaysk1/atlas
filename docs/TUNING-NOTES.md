# Suggestion tuning: learned rules, the weekly tuner and Propose (S7, everything except the web UI)

Branch `feat/reminders` (worktree `~/atlas-reminders`). Local only; nothing deployed. Plan: `~/.lavish/atlas-reminders/PLAN-DRAFT.md` (§4, step S7). The web UI (tray row, thread, Settings → Suggestion rules) is a later step; this file is the API it builds on.

## What it is
- **Rules**: one list of short plain rules the agents add to their prompts ("Learned from your approvals (vN)"). Each rule: stable `id` (`r1`, `r2`, never reused), `text` (≤ 600 chars), `applies` (any of `extract` = chat imports, `canvas`, `links`, `all`), `origin` (`seed` | `tune` | `you` | `you-asked`). One version history (v1, v2 …), exactly one version `active`.
- **Rules v1 = rules 1–4** (`SEED_RULES` in `packages/core/src/rules.ts`). Rules 5 and 6 of the analysis are dropped (CK).
- **Two code filters** (server, in every agent's `propose` path and in the chat-import queue, whatever the prompts say):
  1. *Never again what you dismissed*: same normalized title and target as a suggestion dismissed in the last 90 days → refused.
  2. *Not stale*: an `update_node` built on a chat memory older than the item's last edit → refused.
  Each refusal is a row in `suggestion_drops`; the agent gets `{ proposed: false, dropped: 'dismissed_before' | 'stale', note }`; the runner logs the count after every extract / canvas / links run. Plain `suggestions.propose` (dev seed, tests) is not filtered; MCP `propose` and the other agent write tools are.
- **Weekly tuner** (runner job `tune`): Thursday 04:15 (runner TZ), Sonnet at `--effort high` (one tier up after an errored run), one retry an hour later, one run of the 12/day cap. **OFF until `RUNNER_ENABLE_TUNE=true`.** Skips with "not enough decisions" under 10 new decisions. The server builds its inputs (`get_tuning_inputs`); the CLI has no Atlas access: it writes `proposal.json`; the runner checks the guardrails, withdraws last week's still-waiting proposal and files **exactly one** suggestion. Nothing changes until the user approves.
- **Propose** (runner job `tune-revise`): the user writes a message under the proposal; the server queues a revision and kicks the runner (`POST /kick` on the internal ask endpoint, best effort; the runner also checks the queue every tick). Sonnet at `--effort medium`, no daily cap, takes the job lock (waits for a running asset build). The agent calls `revise_suggestion`, which replaces the proposal **in place** (same suggestion id) and posts a ≤ 3-sentence reply in the thread. Limits: 5 messages per proposal, 20 a day.
- **Guardrails** (`checkProposal` in `packages/core/src/rules.ts`, enforced by the server for the weekly run and revisions alike): ≤ 5 changes; each change cites ≥ 3 real decisions (a revision's change may instead be `source: "message"`); the evidence is recounted from the database; ≤ 30 rules and ≤ 6 KB; the changes list must match the real difference; a rule with origin `you` / `you-asked` cannot be edited or removed by the tuner (a revision may, because it is the user asking); a change the user dismissed before needs 3 newer decisions; a proposal written against an older version is refused (409).

## REST API (for the UI)
All under `/api`; session cookie; writes need the CSRF token. Types and zod schemas are in `packages/core/src/api/contract.ts` (`routes`), the typed client is `createClient(...)` in `client.ts`.

| Client method | Route | Use |
|---|---|---|
| `getRules()` | `GET /rules` | Settings page data: `{ version, rules[], versions[], pendingSuggestionId, bytes, limits }`. `version` 0 and `rules: []` until the first approval. `versions` is newest first: `{ version, state: active|retired|dismissed, createdBy: seed|tune|you, createdAt, summary ("2 changes", "Edited by you", "Reverted to v1", "Dismissed"), ruleCount, changes[] }`. |
| `putRules({ baseVersion, rules: [{ id?, text, applies[] }] })` | `PUT /rules` | Hand edit: the WHOLE list. A rule without `id` is new; a changed or new rule becomes `origin: you` (locked from the tuner). 409 `stale_rules` when `baseVersion` is not the active one, 409 `no_change` when nothing differs. Returns `{ version, activityId }`. |
| `revertRules(version)` | `POST /rules/revert` | Makes that version's rules the NEXT version (history stays linear). 409 `already_active`, 404 for an unknown or dismissed version. Returns `{ version, activityId }`. |
| `sendSuggestionMessage(id, body)` | `POST /suggestions/:id/messages` | **Propose.** Returns the updated suggestion (`revision.state: queued`). 409 `revising` (agent still on the last message), `revision_limit` (5 per proposal), `daily_limit` (20), `not_revisable` (not a rules proposal). |
| `retrySuggestionRevision(id)` | `POST /suggestions/:id/revision/retry` | "Couldn't revise · Try again": queues the same message again. 409 unless `revision.state` is `failed`. |
| (runner only) | `GET /tune/queue` | Bearer propose/full token; `{ queued, nextAt }`. Not for the UI. |

Approve / Dismiss use the existing `approveSuggestion` / `dismissSuggestion`. Both return **409 `revising`** while `revision.state` is `queued` or `working` (the row shows "Agent is revising… usually about a minute" with both buttons disabled). Approving a stale proposal returns 409 `stale_rules`. Approve makes the version active and returns an `activityId` (Activity row "updated the suggestion rules (v3)", Undo → the version before; refused with `undo_conflict` if the rules changed since). Dismiss keeps the proposal as a `dismissed` version (evidence for the tuner; it shows in `versions` but cannot be reverted to).

### The tray row (a suggestion with `op.op === 'set_rules'`)
- `title`: "Update suggestion rules (v3): 3 changes" (first rules: "Suggestion rules (v1): 4 starting rules"). `reason`: "Weekly review of N new approvals and dismissals".
- `op`: `{ op: 'set_rules', baseVersion, version, rules[] (the full new list), changes[], stats? }`. Each change: `{ ruleId, kind: add|edit|remove, why, evidence: suggestionIds, counts: { approved, dismissed }, source: decisions|message }` → "you dismissed 17 of 17" is `counts.dismissed` of `evidence.length`. To show the diff against the current rules, compare `op.rules` with `getRules().rules` by `id`.
- `revision` (null on every other suggestion): `{ state: none|queued|working|failed, note, until, used, max }`. `note` is the plain line to show ("Out of Claude usage until 3:10 PM, will retry then" while `queued`; "Could not revise" while `failed`). `used`/`max` = messages sent / 5.
- `thread[]` (empty on other suggestions), oldest first: `{ id, author: you|tune, body, diff: { added: ruleIds, edited: ruleIds, removed: [{ id, text }] } | null, createdAt }`. `diff` is against the draft before that reply (null = the agent changed nothing, e.g. a push-back).
- Live updates: SSE `suggestion` events with `op: 'updated'` carry the whole suggestion (queued → working → answered / failed). A new SSE event `{ type: 'rules', version }` means the active rules changed (approve, hand edit, revert, undo): refetch `getRules()`.
- Pushes (best effort, to every subscribed device): "Suggestion rules · N changes to review" when a proposal lands, "Rules proposal revised" when the agent answers. Tag `atlas-rules`, opens `/`.

## MCP tools (any scope unless noted)
`get_rules(job?)` (`job` = `extract|canvas|links|all`; returns the rules that apply), `get_tuning_inputs`, `get_drop_counts(since)`, `claim_revision`, `revise_suggestion(id, op, reply)` (only the proposal's own creator), `release_revision(id, until?, note?)`, `fail_revision(id, error)`. `propose` accepts `op: set_rules` (one rules proposal waits at a time: 409 `rules_pending`); `bulk_apply` refuses it (rules only go through the review queue). `list_suggestions` shows `revision`. `claim_revision` / release / fail / revise work only for the agent that proposed it, so the runner's weekly proposal is the one it revises.

## Runner
- Jobs `tune` and `tune-revise` (`apps/agent-runner/src/jobs/tune.ts`, prompts `prompts/tune.md`, `prompts/revise.md`). `atlas-runner run tune --dry-run` prints the proposed diff and files nothing. `atlas-runner seed-rules [--dry-run]` files the first rules (v1) as one suggestion: **run once, by hand, after the deploy** (it refuses when rules exist or a proposal waits).
- `tune-revise` is exempt from the daily cap only (the job lock, back-off and per-CLI limits still apply). A usage limit: the message goes back to the queue "not before" the reset with the note above; after the reset the next tick answers it.
- Extract, canvas and links fetch `get_rules(job)` at the start and add the block to their prompt (nothing is added while there are no rules, or if the server cannot say).
- Environment (names only): `RUNNER_ENABLE_TUNE` (default false), `RUNNER_TUNE_AT` (`thu 04:15`), `RUNNER_ASK_SECRET` + the compose network (the kick; the server needs `RUNNER_ASK_URL` too, both already set for AI mode), `ATLAS_API_URL` (optional; default is the MCP url with `/mcp` → `/api`).

## Database (migration `0009_suggestion_tuning.sql`)
`suggestion_rules` (one row per version; unique partial index = one `active`), `suggestion_messages` (the thread; cascades with the suggestion), `suggestion_drops` (the filters' log, pruned at 90 days), and four `suggestions.revision*` columns. `wipe-world` clears the thread and the log but keeps `suggestion_rules` (the rules are learned settings, like `settings`).

## Tests
- core: `packages/core/test/tuning.test.ts` (filters, versions, undo, guardrails, hand edits, Revert, Propose limits and thread, weekly inputs).
- server: `apps/server/test/tuning.test.ts` (routes, CSRF, kick, queue endpoint, pushes, filters through MCP and the import API, tool permissions).
- runner: `apps/agent-runner/test/tune.test.ts` (weekly run, replace, dismissed-not-reproposed, dry run, revise round trip, usage limit with retry time, `you-asked` survives, seed, schedule, `/kick`).

## Needs a deploy (or the real UI) to check
- Migration 0009 on the live database; the server and runner images with the new env (`RUNNER_ENABLE_TUNE` stays `false`, `RUNNER_TUNE_AT` default).
- Seed v1: `atlas-runner seed-rules` in the runner container, then the user approves it in the real inbox. **Only after that** set `RUNNER_ENABLE_TUNE=true`.
- `atlas-runner run tune --dry-run` against the real data: the diff looks sensible (needs ≥ 10 new decisions after v1; otherwise it reports "not enough decisions").
- One real Propose round trip on the v1 proposal (message → kick → revised proposal and reply in ≤ 3 minutes) with the real Claude CLI and the compose-network kick.
- The real `--effort high` / `medium` flags with the installed Claude Code version, and the real usage-limit text on the first limit hit.
- The push on a real phone ("changes to review", "Rules proposal revised").
- The web pieces: tray row, thread + diff + "revising…", Settings → Suggestion rules, the panel covering the inbox / To do badges (S5/S7 UI step).
