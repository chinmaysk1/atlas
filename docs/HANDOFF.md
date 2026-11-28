# Atlas — handoff (read this first)

Updated: 2026-11-27 20:25 PT by the overseer (Claude session ad1f74c3, herdr pane w1N:p7). Previous overseer eceaf0d1 hit the 5-hour limit at 17:56 and was auto-handed off at 20:11 (the handoff script worked: background-work menu answered, unique agent name, auto mode).

This file is public (the repo is public). Host details live in `docs/private/HOST.md`; never put the IP, SSH details or codes here.

## Where things stand
- **Phase:** P1 Look slice (build). P0 is DONE and pushed (2026-11-27 ~11:00).
- **Live:** the site is up on the VM over valid HTTPS (Let's Encrypt IP certificate, "shortlived" profile, auto-renewed by Caddy), on **its own port 3002** (the user's choice, 11-27, like their other services). Port 80 stays with Atlas for ACME + redirect; 443 is no longer used. The URL is in `docs/private/HOST.md`.
- **User account:** CREATED (setup is closed, confirmed 11-27 ~12:00).
- **Port change is on `main` (75748a1), not on the P1 branches.** Merge `main` into `p1-world` before any P1 deploy, and deploy with `SITE_PORT=3002` (already in `docs/private/deploy.env`).
- **GitHub:** public repo `chinmaysk1/atlas`, branches `main` and `p0-setup`. Every commit uses the user's Gmail (repo-local `user.email`). NEVER the Cal Poly email.
- **Decisions:** all locked decisions are in PLAN.md §1. Don't re-ask them.
- **Plan page (Lavish):** `~/.lavish/brain-map/atlas-plan.html`, http://127.0.0.1:4387/session/cf2c8d99521898b4. Progress + "Needs from you" sit at the top; keep them current.
- **Design review page (Lavish):** `~/.lavish/brain-map/brain-map-plan.html`, http://127.0.0.1:4387/session/d066a2ec5a89d41f
- **Live demo (Lavish):** `~/.lavish/brain-map/brain-map-demos.html`, http://127.0.0.1:4387/session/6311fb51e3400967 (sources in `~/.lavish/brain-map/demos/`; snapshot in `docs/design/`).

## P0 fixes the overseer made after the agent reported
- Oracle VCN security list: added ingress 0.0.0.0/0 TCP 80 and 443 through the console in Chrome (the user signed in). iptables rules were already added by the agent.
- Switched Caddy from the staging CA to production after staging issuance succeeded.
- `default_sni` in the Caddyfile: clients send no SNI to a bare IP, and inside Docker Caddy can't match the certificate by local address, so handshakes failed without it.
- `deploy.sh` now force-recreates caddy, because a single-file bind mount keeps the old Caddyfile after tar replaces it.
- Rewrote all commits from the Cal Poly email to the Gmail address before the first push.
- VM before/after: only ports 80/443 and the containers atlas-caddy/server/postgres are new; the other services kept their uptimes.

## P1 plan (overseer, 2026-11-27)
P1 is split into two Opus-high agents running in parallel (the ≤2 limit), in separate git worktrees:
- **P1-world**, in `~/atlas` on branch `p1-world`: terrain bake (`packages/world/terrain/`), the World engine (`apps/web/src/world/`), palettes, light fog, labels, camera/zoom/fly-in, map UI chrome (search bar visual, zoom pill, sheet, pins, arcs), phone layout, static fixtures. Uses placeholder boxes until the assets land.
- **P1-assets**, in `~/atlas-p1-assets` on branch `p1-assets`: `packages/world/STYLE.md`, code-built kit + landmarks (ring campus, Cal Poly with stadium + P, market hall), the Spotter scene recipe, glb export + manifest, and a viewer page with screenshots against the references.
- **Contract between them:** see "Asset contract" in both agents' briefs, mirrored in `packages/world/CONTRACT.md` (written by P1-assets first).
- **Integration:** when P1-assets reports, the overseer checks its screenshots, then tells P1-world (SendMessage) to merge `p1-assets` and swap the placeholders. Then: screenshot set at 1440×900 + 390×844, real-GPU perf numbers, deploy, and a Lavish review page for the user's P1 gate.

## Next steps
0. **Limit hit 12:05, reset 14:10.** P1-world and the polish agent both stopped mid-task (work saved). The automatic new-chat handoff failed (agent name collision, now fixed in `~/.lavish/limit-handoff.py`), so overseer eceaf0d1 continued. At 15:10 both agents were resumed with SendMessage.
1. P1-world is running (spawned ~11:10, resumed 15:10). It has merged `main` (port 3002).
   - ~15:20: the polish agent finished (trees smaller/cooler/clustered, crisper karts; 530fecf, 0e3c8ed on `p1-assets`).
   - ~15:20: P1-world reported its first full version (screens in `docs/private/p1-world/`; perf: phone emulation 56–57 fps, ≤ 91 calls, ≤ 454k tris).
   - Overseer review: the place scene, sheet, pins and UI are good. Sent back for fixes: (1) scattered terrain trees everywhere → only in revealed areas, natural clumps; (2) region view washed out, revealed vs fog contrast, framing; (3) Cal Poly district: speck in a plain, floating labels, pins off campus, P on the real hill; (4) Night too dark; (5) arcs straight → true arcs with edge chips; (6) re-merge `p1-assets`; (7) optional RTX perf run.
   - ~16:00: fixes DONE (b16d183) and overseer-reviewed: good enough for the gate. Minor leftovers are listed on the review page. RTX 3060 perf: 60 fps everywhere.
   - ~16:10: scan clean (only author lines), pushed `p1-world` + `p1-assets`, DEPLOYED `p1-world` to the VM (bundle, terrain and 22 glbs verified served at :3002). Not merged to `main`; that happens when the user approves the gate.
   - A Lavish review-page agent (Opus low) is building `~/.lavish/brain-map/atlas-p1-review.html` (per-view Looks right / Needs work + notes, overall Approve P1). DONE ~16:20: http://127.0.0.1:4387/session/4ee6a98b9fefdee2, verified in the real Lavish iframe (lavish.queuePrompt/sendQueuedPrompts present, 7 forms, 16/16 images load). The user has the link. The background `lavish-axi poll` was killed by Claude Code for low system memory (~17:30); restart it only when the user asks. Queued feedback is not lost. If this chat is replaced, re-run `lavish-axi poll ~/.lavish/brain-map/atlas-p1-review.html` (queued feedback is never lost).
2a. **P1 verdict 2026-11-27 ~18:00: NOT YET.** User notes: (1) move back to a naturally growing ISLAND, not SLO, with similar categories placed close together; (2) the place camera zooms too far in, and explore NO side sheet, with in-map pin cards to see/add/edit notes and make connections; (3) models too small when zoomed out, labels small, hover areas to see note snippets; (4) HUD slightly bigger on desktop and phone; (5) connections fine; (6) review the next iteration on Lavish, not the server link. Terminal answers (all recommended): land grows (no fog); a real island's terrain (default Oahu, pick by renders); automatic similarity placement + drag; keep Cal Poly. Written into PLAN.md §1a (1d20dd3).
   - Iteration 2 running (spawned ~18:15): **P1-island** (Opus high) in `~/atlas` on branch `p1-island` (terrain, growth, layout in `packages/core/src/placement`, scale, camera, labels); **P1-ui** (Opus medium) in `~/atlas-p1-ui` on branch `p1-ui` (HUD +15%, area hover snippets, in-map cards with add/edit/connect, sheet toggle; owns `map/**` + `world/pins.ts`; e2e on port 4174).
   - ~18:40: P1-ui reported (3 commits; HUD +15%, area hover card, in-map cards with add/edit/connect, sheet toggle, e2e env overrides `ATLAS_E2E_PORT/PG_PORT/DATA`; World.ts hooks = one block at the end of the class (`screenOf`, `addLink`, `addPin`) plus the `WorldPin` import). Overseer review: good. Sent back one refinement: pin-focused card (expand the clicked item, compact "N more here" row) instead of listing the whole place. DONE ~19:10 (b35ec98), overseer-checked. `p1-ui` is finished; waiting on P1-island.
   - Correction: the times above (18:15/18:40/19:10) were estimates. Git shows the real order: P1-island finished 17:49 (0a9a21e), `p1-ui` merged into `p1-island` 17:51 (4f823ca, pushed), combined production shot set made 17:52–17:55 in `docs/private/p1-v2/`, then the limit hit at 17:56.
   - **20:20 (overseer ad1f74c3): reviewed `p1-v2`.** Good overall (island, districts, hover card, option B card, phone card). Four defects found, sent to a fresh **pre-review fix agent** (Opus medium, `~/atlas` on `p1-island`): (1) the hillside P is broken tiles, half buried in a ridge; (2) arcs meet in a "V" on the track floor and cut through pins; (3) landmarks still small at region zoom (~2x on screen wanted); (4) phone region leaves the top third empty. It re-shoots the full set into `docs/private/p1-v2/` (same names) + perf, runs lint/typecheck/tests/e2e, commits on `p1-island`, doesn't push.
   - **20:22: review page v2 agent** (Sonnet medium) is building `~/.lavish/brain-map/atlas-p1-review-v2.html` from the v1 page template; images come from `~/.lavish/brain-map/img/p1v2/sync.py` (PNG→JPG from `docs/private/p1-v2/`). Re-run `sync.py` after the fix agent re-shoots, check the page, then give the user the link and start `lavish-axi poll` on it in the background.
   - If this chat dies: check `git log p1-island` (commits after 4f823ca = fix agent), the "Pre-review fixes" entry in `docs/P1-WORLD-NOTES.md`, and whether the v2 page file exists; respawn whatever is unfinished with the same brief.
   - When both report: merge `p1-ui` into `p1-island` (watch `World.ts`), verify the PRODUCTION build signed in, then build the Lavish review page v2 (growth stages, districts, place A vs B, phone, HUD before/after) and poll it. No server deploy needed for the review.
   - The review-page poll is running again (background) with an agent reply posted. Leftover folder `~/atlas-p1-assets` (locked; branch merged) still needs deleting later.
2b. On the user's verdict: approve → merge `p1-world` into `main`, push, plan page P1 = Done, start P2 (Sonnet high). Needs work → turn the notes into a fix brief for a resumed/fresh P1-world agent.
2. DONE ~12:55: P1-assets reported. 5 landmarks + Spotter scene, all under budget, contract at `packages/world/CONTRACT.md`. Overseer review: good, clearly above boxes. Weak spots: trees (big saturated "lollipops", toy-like) and blobby karts. P1-world was told to merge `p1-assets` now (with the near-plane, MeshoptDecoder, three-dedupe, `drape` and Night notes) and to merge `main` (port 3002) before its final screenshots. A **polish agent** (Opus medium) is running on `p1-assets` for trees + karts only, with no name or contract changes. When it reports, check the before/after shots in `atlas-p1-assets/docs/private/p1-assets/polish/`, then tell P1-world to re-merge `p1-assets`.
3. On the P1-world report: verify the screenshots yourself, run the perf smoke test, push `p1-world` after the secret scan, deploy, and build the Lavish P1 review page (with feedback buttons, per the user's review-page rule). Email the user if they're away.
4. If this chat dies mid-P1: check `git -C ~/atlas log p1-world`, `git -C ~/atlas-p1-assets log p1-assets`, and each agent's `docs/P1-*-NOTES.md` progress log, then respawn the unfinished agent with a resume note.

## Rules for whoever continues
- The user wants: planning and quality from the overseer; work done by subagents (Opus 5.5 low for planning chores, per-phase model/effort in PLAN.md for the build); ≤ 2 subagents at once; short reports.
- Questions in the terminal (AskUserQuestion). Anything visual or interactive on Lavish.
- **Verify the PRODUCTION build behind the real server before showing anything.** Dev-server (Vite) screenshots skip the server's CSP. On 11-27 the live map was blank (CSP blocked the Meshopt WebAssembly decoder) while every agent screenshot looked fine; fixed in the CSP, and `e2e/auth.spec.ts` now fails on any page error.
- Commits: Gmail address only, no co-author/session trailers. Push only after the overseer's secret scan + file-list check.
- Usage-limit handoff is a GLOBAL standing rule. This project's config is `~/.lavish/overseers/atlas.json`; keep it and this file current after every event.

## P0 Setup (built 2026-11-27 by the P0 agent, branch `p0-setup`, merged to `main`)
- **Done:** pnpm monorepo (TS strict, ESLint, Prettier, Vitest, Playwright); `packages/core` (Drizzle schema, SQL migrations, zod); `apps/server` (Hono: health, me, setup, login, logout; argon2id; Postgres sessions with 1-year sliding expiry; lockout + rate limit; CSRF via Origin check + token); `apps/web` (glass setup, login and signed-in screens, works at 390 px); `infra/` (compose project `atlas` with caddy, server, postgres; Dockerfile; Caddyfile; `deploy.sh`).
- **Tests:** `pnpm --filter @atlas/server test` (16 tests, uses embedded Postgres, or `TEST_DATABASE_URL`), `pnpm lint`, `pnpm -r typecheck`, `pnpm e2e` (Playwright desktop + phone; full setup, stay-logged-in, logout, login flow against a local throwaway stack; screenshots land in `test-results/`).
- **Deploy:** put host details in `docs/private/deploy.env` (see the header of `infra/deploy.sh`), then `bash infra/deploy.sh`. Secrets are generated on the server in `~/atlas/infra/.env` and never copied back.
- **Setup code:** the server writes it to `/data/setup-code.txt` (container volume) and logs it on first boot: `docker exec atlas-server-1 cat /data/setup-code.txt`. It is deleted after the account is created.
