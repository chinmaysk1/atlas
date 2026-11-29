# LEVELS: every agent suggestion lands in a place

Branch `levels` (from `main` 27a40a9). Not pushed, not merged, not deployed; nothing run against the live server.

User feedback: Canvas assignments landed as tasks loose in the Cal Poly district. Rule now: a note/task/idea
always lands in a PLACE (the most specific category: a class, a project). Places sit in districts (categories)
inside areas. Missing levels travel as a home path and approval creates them once.

## Home paths
- `create_node.home = { kind: 'area', title, district?, place? }` (contract.ts). `place` is new and optional
  (old `{area, district}` homes still parse and work).
- `resolveHomePathTx` (packages/core/src/services/nodes.ts): under advisory lock 7266007 it finds each level by
  normalized title (trim, collapse spaces, lower-case; JS-side NFKC on the wanted title) under its parent,
  creating what is missing via `createNodeTx` (new places are auto-placed like any created place). Used by
  `createNodeTx` whenever a home has a district or place, so approvals, bulk_apply and direct creates agree.
- Approving a `kind: 'place'` create with a home (an imported project) resolves area → district and reuses a
  same-named place (fills its body if empty) instead of making a second one (suggestions.ts `reusePlace`).
- Tray label (describeOp): `Add a task “Quiz 4” to “CSC 4553” (new place in Academics → Cal Poly)`;
  `(new place in Academics → new district Cuesta)`, `(new place in new area Academics → Cal Poly)`; no suffix
  when every level exists.
- `suggestions.withdraw(id, actor)` + MCP `withdraw_suggestion`: an agent deletes its own pending suggestion.
- MCP: proposals (propose, create_node / bulk_apply with a propose token) of note/task/decision/idea/someday
  into an area or district, or with a home path without `place`, are refused with `misplaced: ...`. Tool
  descriptions + server GUIDE explain levels, home paths, "only big things", no decisions.
- find_sources suggestion matches now carry `by`, `parentId`, `home`.

## Canvas (apps/agent-runner/src/jobs/canvas.ts)
- Home computed in code: `coursePlaceTitle` ("CSC-4553-01 Operating Systems (2268)" → "CSC 4553 Operating
  Systems"), `matchCoursePlace` reuses a place under Cal Poly with the same course code (or, without a code,
  the same leading name). Existing place → `parentId`; else `home: {Academics (or Cal Poly's area), Cal Poly,
  <class>}`. No course → place "Other coursework".
- Each item's `where:` is in the prompt and canvas-new.json; after the CLI run every runner suggestion is
  checked, a wrong one is withdrawn and re-proposed in the right place ("; N moved to the right class").

## Extract (P6 importer suggestions)
- Candidates: `kind: project | task | idea` (no decisions, no notes: overseer decision), `parentId?` or
  `home: {area, district?, place?}`. Pure planner `planImportHomes` (packages/core/src/api/importHomes.ts),
  shared by the server ack and the runner's inbox fallback: projects → places in a district (default
  Projects → General); items → their project's place (home.place, else the chat's project folder name);
  items of a project in the same batch get that project's area/district/spelling; an existing place of that
  name anywhere is used as parentId. A project that already exists → `update_node` of the place's body
  (status + next step), once per chat session, titled `Update the status of “X”`.
- Dedupe with paths: same kind + normalized title + (same parent | same normalized home path | same session).
- Model gets `tree` (compact `Area › District › Place (kind, id)`) in excerpts.json; claim targets up to 300.
- Prompt: only big things (projects with status/next step on top + cold-start detail below, the user's own
  to-dos, someday ideas), good/bad examples, never decisions. Extract tier capped at medium (Sonnet) always.
- Wording: "chat memories" in Settings > Import (`N chat memories received · M waiting · K suggested`), the
  Tokens hint, the job message and the importer README.

## requeue-pending (apps/server/src/cli.ts, src/requeue.ts)
`DATABASE_URL=... tsx src/cli.ts requeue-pending` (dry run) / `requeue-pending --yes`. Deletes PENDING
suggestions with an import excerpt id or a `canvas:`/`codex:`/`claude:` source ref (never approved/dismissed,
never the user's own), clears processed/claim on every chat memory of the same sessions, prints the removed
Canvas refs (indented `canvas:<type>:<id>` lines) for the runner's canvasSeen.

## Tests
- core: home paths (blank island once; reuse per level + labels; project place reuse both orders; withdraw).
- server: MCP misplaced/withdraw/path label; import ack path test (project + tasks + idea share a path,
  batch dedupe, rerun dedupe, decisions rejected), status-update test, requeue-pending CLI test.
- runner: canvas class places (seeded match, blank island two courses → two places, later run reuses, repair
  of a wrong place), coursePlaceTitle unit test, extract levels (inbox), tiers cap.
- Test Postgres for core and e2e now initdb'd UTF8 (like server/runner); the WIN1252 default could not store "→".
- e2e: new ui4-panels test (tray label with new place, approve, Settings wording).

## Progress / resume point
- [x] contract + approval, canvas, extract, MCP, wording, requeue-pending, unit tests, lint, typecheck
- [x] GPU e2e on the production build (port 4198 / pg 54398, fresh ATLAS_E2E_DATA per run, ATLAS_E2E_GPU=1):
  desktop 23/24 then the new LEVELS test failed on the fly (approve focus pointed at a place the client did
  not have yet) -> fixed: `World.focusItem` waits up to 5 s for a just-created place, focus.ts waits 10 s;
  ui4-panels re-run desktop+firefox 10/10. firefox+gate 21/22, the miss = the known UI6 edge-chip drag
  flake, passed on its re-run.
