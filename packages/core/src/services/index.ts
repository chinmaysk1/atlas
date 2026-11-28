import { activityService } from './activity';
import { assetService } from './assets';
import { contextService } from './context';
import { opsService } from './ops';
import { tokenService } from './tokens';
import { createEventBus, type Ctx, type Db, type EventBus } from './core';
import { homeService } from './home';
import { linkService } from './links';
import { nodeService } from './nodes';
import { searchService } from './search';
import { sourceService } from './sources';
import { settingsService } from './settings';
import { suggestionService } from './suggestions';
import { syncService } from './sync';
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
  context: ReturnType<typeof contextService>;
  ops: ReturnType<typeof opsService>;
  sources: ReturnType<typeof sourceService>;
}

/** All services over one database and one event bus (REST today, MCP in P4). */
export function createServices(db: Db, bus: EventBus = createEventBus()): Services {
  const ctx: Ctx = { db, bus };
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
    context: contextService(ctx),
    ops: opsService(ctx),
    sources: sourceService(ctx),
  };
}

export type { AssetJob } from './assets';
export type { SourceMatch } from './sources';
export type { BrainContext, ContextItem, TaskQuery } from './context';
export type { TokenPrincipal } from './tokens';
export { applyOpTx } from './ops';
