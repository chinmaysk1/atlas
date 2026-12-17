import { activityService } from './activity';
import { assetService } from './assets';
import { attachmentService } from './attachments';
import { contextService } from './context';
import { opsService } from './ops';
import { tokenService } from './tokens';
import { createEventBus, type Ctx, type Db, type EventBus } from './core';
import { homeService } from './home';
import { importService } from './imports';
import { linkService } from './links';
import { nodeService } from './nodes';
import { rulesService } from './rules';
import { searchService } from './search';
import { sourceService } from './sources';
import { settingsService } from './settings';
import { suggestionService } from './suggestions';
import { syncService } from './sync';
import { tuningService } from './tuning';
import { worldService } from './world';

export * from './core';
export { UNDO_WINDOW } from './activity';

export interface Services {
  ctx: Ctx;
  bus: EventBus;
  nodes: ReturnType<typeof nodeService>;
  links: ReturnType<typeof linkService>;
  search: ReturnType<typeof searchService>;
  home: ReturnType<typeof homeService>;
  activity: ReturnType<typeof activityService>;
  suggestions: ReturnType<typeof suggestionService>;
  settings: ReturnType<typeof settingsService>;
  world: ReturnType<typeof worldService>;
  sync: ReturnType<typeof syncService>;
  tokens: ReturnType<typeof tokenService>;
  assets: ReturnType<typeof assetService>;
  attachments: ReturnType<typeof attachmentService>;
  context: ReturnType<typeof contextService>;
  ops: ReturnType<typeof opsService>;
  sources: ReturnType<typeof sourceService>;
  imports: ReturnType<typeof importService>;
  /** SUGGESTION TUNING: the learned rules and their versions. */
  rules: ReturnType<typeof rulesService>;
  /** SUGGESTION TUNING: Propose messages and the tuner's revisions. */
  tuning: ReturnType<typeof tuningService>;
}

/** All services over one database and one event bus (REST today, MCP in P4). */
export function createServices(db: Db, bus: EventBus = createEventBus(), opts: { dataDir?: string } = {}): Services {
  const ctx: Ctx = { db, bus, ...(opts.dataDir ? { dataDir: opts.dataDir } : {}) };
  return {
    ctx,
    bus,
    nodes: nodeService(ctx),
    links: linkService(ctx),
    search: searchService(ctx),
    home: homeService(ctx),
    activity: activityService(ctx),
    suggestions: suggestionService(ctx),
    settings: settingsService(ctx),
    world: worldService(ctx),
    sync: syncService(ctx),
    tokens: tokenService(ctx),
    assets: assetService(ctx),
    attachments: attachmentService(ctx),
    context: contextService(ctx),
    ops: opsService(ctx),
    sources: sourceService(ctx),
    imports: importService(ctx),
    rules: rulesService(ctx),
    tuning: tuningService(ctx),
  };
}

export type { AssetJob } from './assets';
export { kindOf, mimeFor, attachmentOut, DESCRIPTION_MAX_CHARS } from './attachments';
export { chunkText, chunkPages, type TextChunk } from './chunk';
export type { SourceMatch } from './sources';
export type { BrainContext, ContextItem, TaskQuery, SummaryCandidate } from './context';
export type { TokenPrincipal } from './tokens';
export { applyOpTx } from './ops';
export { DROP_NOTE, type DropReason } from './filters';
export { applyKnownLandmarks, knownSetFor, KNOWN_DISTRICTS, type KnownPlan } from './known';
