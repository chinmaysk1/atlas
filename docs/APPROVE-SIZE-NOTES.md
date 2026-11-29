# APPROVE-SIZE notes (branch `approve-size`, worktree ~/atlas-fix)

Brief: (A) approval-created areas/districts/places render at the wrong size live until a reload; (B) built-in
Cal Poly campus landmarks for an "Academics → Cal Poly" district (any creation path) + `apply-known-landmarks` CLI.

## Progress
- [x] A: reproduce + root cause
- [x] A: fix + regression e2e
- [x] B: known landmarks rule (core) + places avoid footprints
- [x] B: CLI apply-known-landmarks
- [x] Verify: lint, typecheck, unit, GPU e2e (desktop, firefox, gate), shots in docs/private/approve-size/

## Log
- Repro (e2e/approve-size.spec.ts, before the fix): live area footprint r=0 (riding rad 0.032), place r=0; reload r=260/80.
- **Root cause A:** `World.addEntity` runs for area, district and place of one approval in parallel. The district has no
  model, so its addEntity finishes synchronously and calls `updateRiding`, which shrinks the area's freshly pushed
  model holder to its pop-in scale (0.001: its land is still under water). The area's `finishRiding` then measured
  the model at that scale -> rad ~0 -> `updateSizeTargets` normalization skipped (n=1) -> the raw model (k=1
  instead of ~8) until a reload (init measures before any updateRiding). A single manual add never interleaves.
  **Fix:** `finishRiding` measures at true scale (holder scale 1 while measuring/adding blob, catcher, glow).
- B: `packages/core/src/services/known.ts` (KNOWN_DISTRICTS, applyKnownLandmarksTx on every district create,
  drawnLandmarks for placement, nudge + applyKnownLandmarks for the CLI). `placing.loadMap`: landmarks at their
  drawn spots/radii; an area's own model (kit/scene/asset/queued job) is an obstacle for places, and a district on
  the modelled area spot takes that radius (places start outside the area model; was: on top of it).
- Web: store keeps `landmarks` from every world refresh; MapScreen diffs them into `World.addLandmark/removeLandmark`
  (landmarks used to be boot-only).
- CLI: `apply-known-landmarks [--yes]` (server). CLI events stay in its own process: restart the server after
  `--yes` so open pages resync live (they refetch the world on reconnect, landmarks included).
- Unit: core 86, server 90 (cli test), web 32, runner 55, importer 11. Lint + typecheck clean.
- GPU e2e (4198/54398, fresh data, desktop + firefox + gate): 50 passed, 2 skipped, 2 firefox fails = known flakes
  (ui4-world edge-chip drag, ui4-panels visible-x), both green on re-run; approve-size now also in the firefox project
  (2/2). Shots: docs/private/approve-size/ 1-before, 2-after-approve-no-reload, 3-after-reload (2 == 3), 4-academics-calpoly.
- Gaps: CLI only nudges places inside Cal Poly (existing places on Projects/Personal area models stay where they are;
  new ones keep clear); CLI events need a server restart to reach open pages; a claimed area model job is left alone.
