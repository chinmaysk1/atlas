# Atlas — build plan (v1)

**Approved by the user 2026-11-26; P0 started.** Planned 2026-11-26 with the user, across a Codex voice session and this Claude Code session. This file is the source of truth for the building agents. Design references live in `docs/design/` (screens = demo screenshots, prototype = working three.js demo, references = target-quality images).

## 0. What Atlas is

A private app (desktop browser + iPhone, one user) that works as the user's second brain. Every idea, project, note and task is a place on a stylized 3D map of the San Luis Obispo coast. You zoom it like Apple Maps: region → district → a detailed 3D scene of one place, with its notes in a sheet. The same data is the context store for the user's AI agents: Codex and Claude Code read and edit it through an MCP server, using the user's own subscriptions.

## 1a. Changes after the P1 review (user, 2026-11-27). These OVERRIDE anything below that conflicts.

- **Your own island, not SLO.** The world is the user's own island. Terrain comes from a **real island's elevation data** (default Oahu, for its two mountain ranges, central plain and bays; the final pick goes by renders), shown under Atlas's own names, never the real island's place names.
- **The land grows.** It starts as a small island. Each new area lowers the sea around it, so new land rises along real contour lines, with an animation; every coastline stage looks natural. **No fog of war:** all the land that exists is the user's.
- **Similar things sit together.** New areas and places go next to the most similar existing ones (shared words, links, category; no paid AI). Existing places never move on their own: the user can drag one, and agents can propose moves through the review queue. Addresses stay stable.
- **Landmarks are kept:** Projects = ring campus (Tech district, Spotter's kart track nearby). Academics = the Cal Poly campus, stadium and white "P" on a hillside. Personal = market hall. Positions come from the similarity layout, not real geography. The real-SLO-place placement rule and the SLO gazetteer are dropped.
- **Bigger:** landmark models must read clearly at region and district zoom (scale them up), labels are larger, and the HUD (search, zoom, compass, settings, tray, back chip) is ~15% bigger on desktop and phone.
- **Camera:** the place fly-in frames the whole place scene; it doesn't dive too close.
- **Hover an area** to see snippets of its notes.
- **Place UI is being explored, with two options shown side by side:** (A) today's side sheet, or (B) no sheet: hover a pin for a snippet, click it to expand an in-map card where you read, add and edit notes, and drag from it to another place to make a connection.
- **Review format:** the next P1 iteration is reviewed on a Lavish page (screenshots), not on the live server.
- **P1 APPROVED (user, 2026-11-27 20:28, review page v2: every section "Looks right").** Place view **B: in-map cards** chosen over the side sheet. From P2 on, reading, adding and editing notes and tasks happens in the in-map card (desktop) and the docked card (phone). The side-sheet setting may stay as a fallback but gets no new work. Wherever later sections say "sheet", read "card".

## 1b. Interaction redesign (user, 2026-11-27 ~22:40). OVERRIDES §1a and §1 where they conflict.

The world stays interactive, but the main job is tracking notes and tasks, and that must be fast and visible.
- **Always-on sheets at district zoom.** Every place shows an in-map sheet next to it with ALL its notes and tasks, newest first. Tasks have checkboxes, long lists scroll inside the sheet, and the sheet ends in "+ Add". No hover or click needed: at a glance you see everything in the district. Sheets avoid each other and the HUD. On phone they compact (scrollable, smaller), but the content stays visible.
- **Click to create.**
  - Click an existing area or place → an inline box right at the click (Note / Task, Enter saves into that place's sheet, Esc cancels).
  - Click empty island land → a new category right there. Zoomed out to the island, it's a new top-level area. Zoomed into a district, it's a new place in that district at the click point.
  - The search bar still adds with automatic similarity placement.
  - Controls stay dynamic: click on a thing acts on it, click on land creates, drag from an item links, and drag on empty space pans.
- **Labels stay visible at every zoom** (they never vanish when zoomed far in; they shrink or declutter instead).
- **No automatic camera rotation.** No orbit in place scenes (it broke drag-to-link) and no automatic heading changes on fly-ins or in the region view. The heading only changes when the user rotates. Drag-to-link stays.
- **Landmarks keep a fixed size at every zoom** (the zoom-out exaggeration is removed). Instead, size follows content in gentle steps: normal up to ~5 items, growing in a few visible steps to at most ~2x at 50+ items.

## 1c. UI round 4 (user, 2026-11-28). OVERRIDES §1b, §1a and §1 where they conflict. Details: `docs/UI4-BRIEF.md`.
- **APPROVED 2026-11-28 16:22.** Favorite island style: Night. Follow-ups (UI round 5, `docs/UI5-BRIEF.md`): Ctrl+Z/Ctrl+Y undo/redo stack; open cards always above world labels, no wrapped/overflowing text.
- Links: **always-on soft arcs** between linked places at every zoom (faded; brighter for selected/hovered). Replaces "arcs only for the selected place".
- Drag-to-link shows off-screen places as edge chips during the drag (no zoom change); places move by press-and-drag.
- Sizes: **same base per level + content** (all area landmarks share one base, places smaller, up to ~2x with content; agent models normalized to the level's footprint).
- Model style: **literal hero element in bold real colors**, the rest clean and white (relaxes the white/accent share limits).
- Settings: **site theme** (UI) and **island style** (world colors, presets + custom color pickers) are separate; the dark island is less gray.
- Cursor-first: visible ✕ on every mode, edit/delete everywhere, map gets every zoom gesture (never the browser's page zoom), approve a suggestion → fly to it and highlight.
- Smooth 60 fps in Firefox and Chromium; fluid menus.
- After this round the world is EMPTIED to a **blank island** (nothing kept), then P6 and P7.

## 1d. UI round 6 + attachments (user, 2026-11-28 ~20:30). OVERRIDES §1c and earlier where they conflict. Details: `docs/UI6-BRIEF.md`.
- UI round 5 APPROVED (models with a literal signature hero: Looks right).
- **No place card.** Clicking a note/task in a district sheet opens a **note sheet attached to the side of that sheet**, with the note as its focus (phone: replaces it, back arrow).
- **Attachments** on notes/tasks: images, PDFs, video, any file; 25 MB per file, 200 MB video, warning past 5 GB total. Inline viewers. Findable by agents: PDF/doc text extracted and searchable by page; images, videos and scanned PDFs get a short Haiku description + visible text. No speech transcription.
- **Agent context stays small:** project/area summaries, capped MCP responses (~4k tokens) with "more" cursors, `read_attachment` by pages. Search stays keyword + trigram + links; zero-result searches are logged to judge meaning-based search later.
- **Landmarks (areas/districts) can be moved** like places.
- **Nothing hidden:** every action has a visible affordance (hover ⋯ next to names, grips, shortcuts listed); nothing right-click-only or shortcut-only.

## 1e. What Atlas keeps + locations (user, 2026-11-29). OVERRIDES §1d and earlier where they conflict.
- **Reader:** the user AND their agents. Short notes on top for scanning; enough underneath (plus locations) for an agent to pick a project up cold.
- **Keep:** projects (what it is, status, next step), the user's OWN to-dos, ideas not started. Life areas: projects/code, school, personal life, creative work, work/jobs, things learned (learnings are added by the user, not mined).
- **Not on the map:** decisions + why (they live in each project's repo docs: "we do not want random slop text and decisions on this map"); agents' build steps, tests, debugging; tools/MCP servers the user built to get a task done (the task is what matters); one-day experiments (e.g. the Kalshi bot).
- **From chats:** only big things (the above). Extract runs on Sonnet (never Opus), paced under the daily cap. The importer's raw pieces are called **chat memories** in the UI.
- **Category levels:** a note/task always lands in a PLACE (area → district → place → item), never loose in an area/district. Canvas: one place per class under Academics → Cal Poly. Imports: each project is a place in a theme district; its to-dos go inside it. Approval creates missing levels once.
- **Locations:** any area/district/place/note/task can hold folder/file paths on the PC or URLs. On this PC a click reveals the folder in File Explorer (an `atlas-open:` link handler installed with the importer; reveal only, never runs files); elsewhere: path + Copy. A project's folder is suggested automatically from the chat's working folder.

## 1. Locked decisions (don't re-litigate)

**World and look**
- Stylized 3D, all ours ("Option C"). No streamed photoreal tiles. Target quality is Apple Maps' detailed 3D / Mapbox Standard landmarks (`references/apple-maps-3d.jpg`, `references/mapbox-standard-landmarks.jpg`), not the placeholder boxes in the demo.
- (SUPERSEDED by §1a: own island) Terrain comes from real San Luis Obispo elevation (Morro Bay, Morro Rock, Los Osos, the Nine Sisters, Cal Poly, downtown SLO). Bbox: S 35.22, N 35.42, W -120.90, E -120.60.
- Minimal: only things the user has added exist. No filler buildings.
- (SUPERSEDED by §1a: no fog; the land grows) Fog of war, LIGHT. Unused land stays visible but muted (~30% desaturated, faint haze). Water stays blue. Revealed areas get full color and detail. Each new area or project reveals the land around it with an animation.
- (SUPERSEDED by §1a: similarity placement) Placement rule: if a real SLO place is an *obvious* fit, use it (Cal Poly for academics and sports, a real grocery store for groceries, trailheads and beaches for outdoor plans). Otherwise invent a landmark on open land outside town (e.g. the Apple-Park-like ring campus for Projects, east of Morro Bay).
- (Positions SUPERSEDED by §1a) Areas at launch: **Projects** (ring campus, Chorro Valley ~35.3592,-120.8210; district "Tech district"; Spotter's small kart track ~600 m east), **Academics** (Cal Poly at its real spot: campus, stadium, the white "P" on the hill), **Personal** (market hall in downtown SLO ~35.2797,-120.6627).
- Palettes: Day (default), Golden hour, Dusk, Night (dark mode, dark glass UI), plus user-pickable Primary (dots/pins/arcs, default #0a84ff) and Secondary (selection, default #34c759) accents.

**Zoom and interaction**
- Region: main-category labels only (where GTA would show county names). District: subcategories appear (Tech district, Cal Poly, Downtown SLO). Place: click a place, or zoom in far enough, and the camera flies down into a detailed 3D scene of that place. No walking or street view.
- Hover highlights an area. Click it or its label to zoom in. Never "Open ___" buttons.
- Place sheet: floating side card on desktop (340 px, top-left under search), bottom sheet on phone. Segments: Notes · Tasks · Connected.
- Inside a place scene, open tasks and recent notes float as small glass pins anchored to spots in the scene (hotspot-card feel, `references/ui-hotspot-cards.jpg`). Tapping one opens it in the sheet.
- Links between ideas are drawn only when a place is selected (thin arcs to connected places) and listed under Connected.
- One bar does both: "Search or add a thought". Results show as you type. The last row adds the text as a new thought → card with type, suggested home (+2 alternates) and suggested links → Add.
- Review queue + activity log live behind a tray button top-right (Suggestions | Activity).

**UI style**
- Apple Maps / iOS 26 translucent "Liquid Glass" controls. Inter (or SF on Apple devices). Cool white surfaces, no orange.
- Desktop sizes like a real Mac app, never iPad-sized: search 300×36, 13 px text, zoom pill 32 px wide, sheet 340 px. The demo CSS (`prototype/map.css`) is the sizing baseline.
- The user is very picky. Flat, airy, aligned, plain words, brief text, info icons for long explanations.

**Data and AI**
- One backend for the map and the agents. Postgres. Typed nodes, typed links, sources, revisions, activity log.
- MCP gives Codex and Claude Code everything the app can do, including delete, restore, merge and bulk edit. Changes the user asks an agent for apply directly. Things an agent discovers on its own (links, new places, merges) go to the review queue. Scheduled runs only ever propose.
- Search v1: Postgres full-text + trigram + approved-link expansion. No paid embeddings.
- The brain starts seeded from the user's Codex + Claude Code history and Canvas, all staged as suggestions for review.

**Growth and assets**
- New items appear instantly from a built-in kit of 3D pieces. No AI on the hot path.
- When nothing in the kit fits (say, a ramen recipe), a placeholder marker appears ("Model coming on the next agent run"). A scheduled Codex/Claude run builds a custom model from code shapes in the house style. No paid text-to-3D.

**Platform and hosting**
- Name: **Atlas**. Phone = installable web app (PWA), no native app.
- Host: the user's Oracle VM (a shared box, Ubuntu 22.04, aarch64, 2 vCPU, 11 GB RAM, Docker installed). Address, SSH access and the services already running there: see docs/private/HOST.md. Never touch or restart those.
- Access: the VM's address with username + password login. PWAs and secure cookies need HTTPS, so serve HTTPS on that address, on Atlas's own port (see §9): Caddy with a Let's Encrypt IP-address certificate if issuance works, otherwise an sslip.io hostname with a normal LE certificate (see docs/private/HOST.md). Plain HTTP only redirects.
- Agent jobs that run while the user is away run ON THE VM: Claude Code + Codex CLIs signed in with the user's subscriptions, on a schedule.

## 2. Views and acceptance (screens in `docs/design/screens/`)

| # | View | Reference | Done when |
|---|---|---|---|
| 1 | Region | demoSLO-1, demoFog-1 | Only area labels show. Fog is light. Morro Rock, the bay and the coast are readable. Night works (demoFog-2). |
| 2 | District | demoSLO-2/3/4 | Subcategory labels fade in. Landmarks read clearly at this zoom. |
| 3 | Place scene + sheet (desktop) | demoC-3 (layout only), demoA-5 (detail target) | The fly-in lands on a detailed scene at the quality bar in §6. The sheet is compact. Pins appear. |
| 4 | Read/edit note | demoUI flows, prototype | Note opens in the sheet, edits in place (markdown), autosaves, keeps revisions. |
| 5 | Phone set | demoSLO-7, demoUI-7 | Bottom sheets, full-width search, thumb reach. 30+ fps on an iPhone 12-class device. |
| 6 | Add a thought | demoUI-1/2/3 | Type → results + "Add …" row → card (type, home + 2 alternates, links with reasons) → Add → pin drops at home. |
| 7 | Review queue | demoUI-5 | Agent suggestions with source, time and reason. Approve/Dismiss. Hover previews on the map. Badge count. |
| 8 | Connections | demoUI-5 (arc), sheet Connected tab | Arcs only for the selected place. The Connected list opens linked items. |
| 9 | Search results | demoUI-1 | Mixed results (places, notes, tasks) with breadcrumbs. Hover highlights on the map. Keyboard nav. |
| 10 | Growth moment | demoUI-4 | New place: reveal animation, then a kit model or placeholder with the caption. The model swaps in later without a reload. |
| 11 | Activity log | demoUI-6 | Who (You/Claude/Codex/Importer) did what, where, when. Restore on deletes. Undo for the last 20 actions. |
| 12 | Settings | demoSLO-6 (palette) | Palette + accents, account (password change), MCP tokens (create/revoke, copy config snippet), import status. |

## 3. Architecture

```
atlas/
  apps/web          Vite + React 19 + TypeScript. UI chrome in React; 3D in a vanilla three.js
                    "World" engine (ported from prototype/map.js) behind a typed command/event API.
  apps/server       Node 22 + TypeScript + Hono. REST/JSON for the web app, MCP (Streamable HTTP,
                    @modelcontextprotocol/sdk) at /mcp. Both call packages/core services.
  apps/importer     Node CLI for the user's Windows PC (Task Scheduler, hourly). Reads Codex + Claude
                    Code history and uploads new excerpts.
  apps/agent-runner Container on the VM: Claude Code + Codex CLIs, cron, job scripts.
  packages/core     Domain types, zod schemas, services (nodes, links, search, placement, review,
                    activity, assets, revisions), Drizzle schema + migrations.
  packages/world    Terrain/gazetteer bake scripts, kit glTF sources, style guide, scene composer.
  infra/            docker-compose.yml (caddy, server, postgres, agent-runner), Caddyfile,
                    backup scripts, deploy script.
  docs/             PLAN.md, design/, HANDOFF.md (running log), decisions.md
```

- **Postgres 16** in its own container on a private Docker network (never the host's 5432), with a named volume.
- **Static world assets** (terrain chunks, glTF, textures) are served by Caddy with long cache headers and cached by the service worker.
- **PWA:** manifest, icons, a service worker (app shell + world assets) and an IndexedDB outbox, so thoughts typed offline sync later.
- **Real-time:** one Server-Sent Events stream per client (node/asset/suggestion changes), so changes from an agent show up live.
- **Budgets on the shared VM:** Atlas containers ≤ 2.5 GB RAM total, ≤ 5 GB disk (excluding backups rotated to ≤ 2 GB).

## 4. Data model (Drizzle, `packages/core/db`)

- `nodes`: id uuid, kind (area | district | place | project | idea | task | note | someday | decision), title, body_md, status (open | done | archived | null), priority (0–3), due_at, revisit_at, parent_id (containment tree), sort, created_by (actor), timestamps, deleted_at (soft delete), search tsvector (generated, title weight A, body B).
- `links`: id, src, dst, kind (related | supports | part_of | blocks | mentions), reason, state (approved | suggested | dismissed), created_by, timestamps, deleted_at. Unique on (src, dst, kind) for live rows.
- `places`: node_id pk, lat, lon, footprint_m, address (stable slug, never reused), reveal_radius_m, asset_id, real_place (osm id + name, nullable), placed_by.
- `assets`: id, kind (kit | custom | placeholder), name, tags[], glb_path, preview_path, style_version, status (queued | building | ready | failed), spec_json, created_by.
- `asset_jobs`: id, node_id, spec (what to build + style guide version), status, claimed_by, attempts, error, timestamps.
- `suggestions`: id, op_json (the exact operation it would apply), reason, source_ref, created_by, state (pending | approved | dismissed), timestamps.
- `revisions`: id, node_id, snapshot_json, actor, at. Kept on every update.
- `activity`: id, actor, action, target_id, summary, undo_json, at.
- `sources`: id, node_id, tool (codex | claude | canvas | manual), session_id, path, excerpt (≤ 2 KB), url, at. Excerpts only; full transcripts never leave the PC.
- `gazetteer`: id, name, category, lat, lon, osm_id. A baked SLO POI extract (universities and campus buildings, stadiums and fields, grocery stores, markets, cafés, parks, trailheads, beaches, piers).
- `users` (single row, argon2id hash), `sessions`, `tokens` (name, hash, scope full | propose, last_used, revoked), `settings` (palette, accents).

Every write goes through a service that, in one transaction: validates (zod), writes, records a revision + activity row, and emits an SSE event. MCP and REST share these services, so behavior is identical.

## 5. Placement engine (`packages/core/placement`)

1. **Classify** the thought: kind (from the chosen chip), keywords, explicit mentions ("@spotter"), and FTS similarity to existing nodes.
2. **Home candidates**, in priority order:
   1. An existing place/project with strong similarity (show the reason: "Mentions 'voice'; Spotter holds your voice work").
   2. A category → gazetteer match when the fit is obvious (groceries → nearest real grocery store in downtown SLO; class/quiz/lecture → Cal Poly; hike/trail/beach → trailhead or beach POI).
   3. Otherwise invent: pick an open lot near the parent area's anchor. Lots must be flat (slope < 8°), not water, not overlapping, and outside town for invented landmarks. Use the baked slope + landuse mask, seeded by node id, so placement is deterministic.
3. **Show** the best home + 2 alternates + up to 3 suggested links with reasons. The user confirms with Add.
4. **On Add:** create the node. For a new place, assign a stable address + coordinates, reveal the land around it, and place a kit model, or a placeholder + asset job.
5. When agents are connected they can propose better homes and links through MCP. Those always go to the review queue.

Unit-test the engine with a fixture table: "Blind-test the new voice clips" → Spotter; "UI/UX quiz 4 Tuesday" → Cal Poly; "Buy eggs and milk" → grocery store in downtown SLO; "Spicy miso ramen recipe" → new Kitchen in Personal (placeholder); "Hike Bishop Peak Saturday" → Bishop Peak trailhead.

## 6. World rendering (`apps/web/src/world`, `packages/world`)

- **Terrain:**
  - Bake AWS Terrain Tiles (terrarium) for the bbox at z13 as the base (~15 m), plus z15 patches (~4 m) around every revealed place for close-ups.
  - Quadtree chunks with skirts, Uint16 decimeter heights.
  - A baked slope/landuse mask for placement.
  - Clean coastlines from OSM water polygons.
- **Shading:** Apple Maps Explore palette, soft hillshade, the four palette presets, instanced stylized trees only in revealed areas, soft contact shadows under landmarks.
- **Fog:** a reveal mask texture (feathered, slightly noisy edges) blended in the terrain shader. Light style per §1. `reveal()` animates over ~1.2 s.
- **Labels:** an HTML overlay with zoom-level visibility rules and collision avoidance. Real-geography labels (Morro Rock, Morro Bay, Bishop Peak) appear faint.
- **Landmarks and kit:** glTF (meshopt + KTX2) in one house style: soft whites, light-blue glass, muted materials, gentle bevels. The style guide is `packages/world/STYLE.md`, which asset agents must read.
  - Kit v1 (~25 pieces): office block, small house, shop front, market hall, campus hall, library, stadium bowl, sports field, garage/workshop, studio, lab, café, kitchen counter set, park/lawn, trailhead sign, beach shelter, pier, kart track segments + curbs, tire wall, grandstand, sim rig, desk + monitors, shelving, bench, generic marker.
- **Place scene composer:** each place type has a layout recipe (pad size, slots for kit pieces, pin anchor slots, camera presets for the fly-in + gentle orbit). Spotter's recipe: a kart track with curbs and a checkered start line, 3–4 karts, a pit garage with its door open showing a sim rig and monitors, tire walls, a small grandstand and a couple of trees.
- **Pins:** glass hotspot cards anchored to scene slots (title + small type icon). They collapse to dots when crowded.
- **Arcs:** Line2 arcs in the Primary color, only for the selected place.
- **Quality bar** (Phase 1 gate): side-by-side with the references, landmarks and the Spotter scene must look like Apple/Mapbox-grade stylized 3D, not boxes. 60 fps on a typical desktop; ≥ 30 fps on an iPhone 12-class device (pixel ratio cap 2, < 150 draw calls, < 500k visible triangles, < 64 MB textures).

## 7. MCP server (`/mcp`, Streamable HTTP)

- **Auth:** `Authorization: Bearer <token>`. Tokens are created in Settings and stored hashed.
  - Scope `full`: interactive Codex/Claude on the PC.
  - Scope `propose`: scheduled runs. Every write becomes a suggestion.
  - The token name is the actor in the activity log.
- **Read tools:**
  - `search(query, types?, under?, status?, limit=10)`: small source-backed results with breadcrumbs.
  - `get_node(id, depth=1)`
  - `get_context(project | id)`: goal, open tasks, recent notes and decisions, links, sources. Marks what's current vs historical.
  - `list_tasks(filter)`, `get_links(id)`, `get_activity(since)`, `list_suggestions(state)`, `get_world(ids)`, `get_style_guide()`.
- **Write tools:**
  - `create_node`, `update_node`, `move_node`, `set_status`, `link`, `unlink`, `merge_nodes(keep, merge[])`.
  - `delete_node` (soft), `restore_node`, `purge_node(id, confirm: true)`.
  - `bulk_apply(ops[])`: one transaction, all or nothing.
  - `propose(op, reason, source?)`, `resolve_suggestion(id, approve | dismiss)`.
- **Asset tools:** `list_asset_jobs`, `claim_asset_job`, `submit_asset(job_id, glb_base64, preview_png_base64)`, `fail_asset_job`.
- Tool descriptions tell agents to apply what the user asked and to `propose` anything they discovered on their own.
- **Client setup** (shown in Settings with copy buttons): Claude Code `claude mcp add --transport http atlas https://<host>/mcp --header "Authorization: Bearer …"`; Codex `[mcp_servers.atlas]` with `url` and `bearer_token_env_var`.

## 8. Agent runner (VM) and importer (PC)

- **Agent runner** container: Node + Claude Code CLI + Codex CLI, signed in with the user's subscriptions. Device/OAuth login is done once; the user only approves in the browser. It reaches the MCP server over the Docker network with a `propose`-scope token (the asset job token may submit assets). Jobs:
  - `assets` (every 30 min if queued): build custom glTF from code shapes per STYLE.md, render a preview, and self-check against the style guide before submitting. Two attempts max, then mark it failed and leave the placeholder.
  - `links` (nightly): propose links and merges for recently changed nodes, with reasons.
  - `canvas` (every 6 h): read upcoming assignments and announcements via the user's existing canvas-mcp cookies (the keepalive on the same VM (see docs/private/HOST.md)) and propose tasks under Academics → Cal Poly.
  - `extract` (when imports arrive): turn uploaded chat excerpts into proposed projects, tasks and decisions with source refs.
  - Everything is rate-limited to protect the user's 5-hour usage windows: one job at a time, a nightly cap, and a back-off when a CLI reports a limit.
- **Importer** (Windows, hourly via Task Scheduler while the PC is on):
  - Reads `~/.codex/sessions/**/*.jsonl` and `~/.claude/projects/**/*.jsonl`, tracking a cursor per file.
  - Extracts user/assistant text only and drops tool output and images.
  - Uploads ≤ 2 KB excerpts with session ids to `/api/import`.
  - Full transcripts never leave the PC.
  - First run: backfill the last 90 days, then incremental.

## 9. Security and ops

- Account: on first visit Atlas shows "Create your account". The user picks their own username and password (argon2id). The screen is gated by a one-time **setup code** that the server generates on first boot and writes to the VM logs + `/data/setup-code.txt` on the data volume. The overseer hands it to the user, so nobody else can claim the account. Setup closes for good after use.
- Stay logged in: one login per device is enough. Session cookie is httpOnly, Secure, SameSite=Lax, with a 1-year sliding expiry (refreshed on use) that lasts until explicit logout. Settings lists signed-in devices with Sign out. Login is rate-limited with lockout. CSRF protection on mutating REST routes.
- Atlas serves HTTPS on its own port (3002, like the user's other services; user's choice 2026-11-27), and keeps port 80 for certificate renewal + redirect. Only those two are open for Atlas. The app, Postgres and the runner aren't published on host ports. Check the Oracle security list and `iptables`/`ufw`; Oracle images often block 80/443 in iptables by default.
- Backups: nightly `pg_dump` (gzip) + world asset folder, 14-day rotation on the VM. Do a restore drill in Phase 7.
- Secrets live in `infra/.env` on the VM (never committed). `.env.example` in the repo.
- **The repo is PUBLIC on GitHub** (user's choice). Never commit secrets, tokens, the VM's IP/SSH details, the host's service list or personal data. Host-specific notes live in `docs/private/` (gitignored). Before every push: run a secret scan (gitleaks if available, otherwise a grep for keys, tokens, IPs and emails) and check the staged file list.

## 10. Phases (each ends with tests passing, screenshots, HANDOFF.md updated, and the progress page updated)

| Phase | Scope | Agent model / effort | Gate |
|---|---|---|---|
| **P0 Setup** | Monorepo (pnpm, TS, ESLint, Vitest, Playwright), docker-compose, Caddy HTTPS on the VM address, login page, health check, deploy script (`infra/deploy.sh` via SSH + `docker compose up -d --build`). | Sonnet medium | `https://<host>/` shows the login over valid HTTPS. Existing VM services are untouched (compare `ss -ltnp` before/after). |
| **P1 Look slice** | Production-quality world: SLO terrain chunks + z15 patches, palettes, light fog, labels, the three landmarks (ring campus; Cal Poly with stadium + P; market hall), the Spotter place scene per §6, pins, arcs, sheet, desktop + phone. Static fake data. | **Opus high** (3D craft) | **The user approves the screenshot set and the live build on desktop and iPhone.** Nothing past P1 starts before this. |
| **P2 Core loop** | Schema + migrations, services, REST, SSE, web app on real data: create/edit/move/link/delete/restore/merge, search + add bar, sheet editing, revisions, activity + undo, Settings, PWA install + offline outbox. | Sonnet high | E2E: add → find on phone → edit on desktop → appears live in both. Offline add syncs. |
| **P3 Placement + growth** | Gazetteer bake, slope/landuse mask, placement engine + fixture tests, reveal, kit placement, placeholder flow, stable addresses. | Opus medium | All §5 fixtures pass. Growth moment matches view 10. |
| **P4 MCP** | Full tool set, token scopes, contract tests, setup snippets. | Sonnet medium | From real Codex and Claude Code on the PC: "What's open for Spotter?" answers with sources; asking an agent to delete + restore a note works and is logged. |
| **P5 Agent runner** | Container, CLI logins, the four jobs, limits/back-off, asset style self-check. | Opus medium | A ramen-recipe placeholder becomes a custom model overnight. Canvas tasks arrive as suggestions. |
| **P6 Importer + seed** | Windows importer, extract job, first seed batch into the review queue (projects found in the user's history; list in docs/private/HOST.md). | Sonnet medium | The user reviews the first batch. No duplicates on re-import. |
| **P7 Hardening** | Backups + restore drill, iPhone perf pass, security review (`/security-review`), docs, final polish. | Sonnet medium + review | Restore drill passes. iPhone ≥ 30 fps. Review findings fixed. |

**Tests throughout:** Vitest for services/placement, API integration against a throwaway Postgres container, MCP contract tests, Playwright E2E at 1440×900 and 390×844 with screenshot baselines approved by the user in P1, plus a headless perf smoke test.

## 11. How the building agents work unattended

- One overseer session runs the plan. Subagents per task, ≤ 2 at once, each with an explicit model + effort (table above), short reports (≤ 250 words).
- Keep `docs/HANDOFF.md` current: phase, done, next, blockers, how to resume. Keep a Lavish progress page with "Progress" and "Needs from you" near the top.
- Before showing the user anything: verify it in the real app (screenshots at both sizes; for the 3D, a real GPU run).
- Commit per task on a phase branch, with no co-author or session trailers (user preference). Push to the user's PUBLIC GitHub repo `atlas` after the pre-push secret scan in §9; merge each phase branch to main when its gate passes.
- Never touch other services on the VM. Never print or commit secrets.
- When usage limits hit: stop cleanly, note the resume point in HANDOFF.md, and arm a one-shot wake-up after the reset.
- Email the user (Gmail connector) when a phase gate needs them or when blocked, if they're away.

## 12. What v1 can't do (agreed limits)

- Not photoreal. The stylized look is the ceiling.
- No street view or walking.
- Custom models are simple, code-built shapes in the house style, and they arrive on the next agent run, not instantly.
- The phone app is a home-screen web app: no App Store presence, and no background sync (it syncs when opened).
- Runs only while the VM is up. New PC chats import only while the PC is on.
- Search is keyword + links. "Fuzzy meaning" search (embeddings) is a later add if real queries miss.

## 13. Needs from the user

1. ~~Approve the P1 look slice~~ Approved 2026-11-27 (place view B).
2. Create the Atlas account (own username + password) with the one-time setup code the overseer provides.
3. ~~Approve the one-time CLI logins on the VM~~ Done 2026-11-28: Claude Code signed in (`claude setup-token`). Codex skipped: the user's org does not allow it; the runner uses Claude only.
4. If the Oracle security list blocks Atlas's ports and the agent can't open it via CLI: open them in the Oracle Cloud console (the agent will give exact steps).
5. Add Atlas to the iPhone home screen (Safari → Share → Add to Home Screen).
6. Review the first import batch in the review queue.
7. ~~GitHub~~ Decided: public repo `atlas` on the user's GitHub (2026-11-26).
