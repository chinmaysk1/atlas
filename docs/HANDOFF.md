# Atlas — handoff (read this first)

Updated: 2026-11-27 ~10:05 PT by the overseer (Claude session eceaf0d1, herdr pane w1N:p2). The previous overseer (77b9e097) hit the 5-hour limit at 23:29 on 11-26 and was handed off at 09:57.

## Where things stand
- **Phase:** P0 Setup (build). Plan approved 2026-11-26 ~23:30.
- **Limit hit 11-26 23:29:** the first P0 agent had only done `git init -b main` in `atlas/` and `docs/private/vm-before.txt`. The plan page's Progress/"Needs from you" update DID land.
- **2026-11-27 ~10:05:** P0 respawned fresh (Sonnet medium, background) with the same brief plus that resume note. It must not push until the overseer checks the file list + secret scan.
- **Decisions:** all locked decisions are in PLAN.md §1. Don't re-ask them.
- **Design review page (Lavish):** `~/.lavish/brain-map/brain-map-plan.html`, http://127.0.0.1:4387/session/d066a2ec5a89d41f
- **Live demo (Lavish):** `~/.lavish/brain-map/brain-map-demos.html`, http://127.0.0.1:4387/session/6311fb51e3400967
  - Sources: `~/.lavish/brain-map/demos/` (demo-c.dev.html, map.js, map.css, world.json, data/slo-height.*).
  - `demo-c.html` is GENERATED: `python -I <scratchpad>/build_inline_c.py ~/.lavish/brain-map/demos`. A copy of the builder is in `docs/design/prototype/`.
  - Why inline: Lavish iframes are sandboxed, so local fetches and module script URLs fail there.
- **Snapshot:** `docs/design/` holds screens/, prototype/ and references/.

## Next steps
1. DONE: PLAN.md rendered as a Lavish plan page, `~/.lavish/brain-map/atlas-plan.html`, http://127.0.0.1:4387/session/cf2c8d99521898b4. Now waiting on the user: plan approval, Atlas username, and private GitHub repo yes/no (PLAN.md §13 items 1, 2, 7).
2. APPROVED 2026-11-26 ~23:30. The user wants: their own username + password via a one-time setup code, stay logged in (1-year sliding), and a PUBLIC GitHub repo `atlas` (PLAN updated). P0 is running (Sonnet medium subagent, respawned 11-27 ~10:05). It must NOT push until the overseer checks the public file list + secret scan, then replies "push". When P0 reports: verify HTTPS + screenshots, give the user the URL + setup code, update the Lavish Progress section, and start P1 (Opus high).
3. If this chat dies mid-P0: check `git -C atlas log p0-setup`, `docs/private/` and the VM (`docker ps` for atlas-*), then respawn P0 with a resume note listing what's already done.

## Rules for whoever continues
- The user wants: planning and quality from the overseer; work done by subagents (Opus 5.5 low for planning chores, per-phase model/effort in PLAN.md for the build); ≤ 2 subagents at once; short reports.
- Questions in the terminal (AskUserQuestion). Anything visual or interactive on Lavish.
- Usage-limit handoff is a GLOBAL standing rule. This project's config is `~/.lavish/overseers/atlas.json`; keep it and this file current after every event.

## P0 Setup (built 2026-11-27 by the P0 agent, branch `p0-setup`)
- **Done:** pnpm monorepo (TS strict, ESLint, Prettier, Vitest, Playwright); `packages/core` (Drizzle schema, SQL migrations, zod); `apps/server` (Hono: health, me, setup, login, logout; argon2id; Postgres sessions with 1-year sliding expiry; lockout + rate limit; CSRF via Origin check + token); `apps/web` (glass setup, login and signed-in screens, works at 390 px); `infra/` (compose project `atlas` with caddy, server, postgres; Dockerfile; Caddyfile; `deploy.sh`).
- **Tests:** `pnpm --filter @atlas/server test` (16 tests, uses embedded Postgres, or `TEST_DATABASE_URL`), `pnpm lint`, `pnpm -r typecheck`, `pnpm e2e` (Playwright desktop + phone; full setup, stay-logged-in, logout, login flow against a local throwaway stack; screenshots land in `test-results/`).
- **Deploy:** put host details in `docs/private/deploy.env` (see the header of `infra/deploy.sh`), then `bash infra/deploy.sh`. Secrets are generated on the server in `~/atlas/infra/.env` and never copied back.
- **Setup code:** the server writes it to `/data/setup-code.txt` (container volume) and logs it on first boot: `docker exec atlas-server-1 cat /data/setup-code.txt`. It is deleted after the account is created.
- **Open:** public HTTPS needs 80/443 opened in the Oracle VCN security list (details in `docs/private/HOST.md`). Until then the cert is a staging-CA attempt that cannot validate.
