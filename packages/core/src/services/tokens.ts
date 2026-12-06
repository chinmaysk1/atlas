// MCP tokens: created in Settings, shown once, stored as a SHA-256 hash (the token is 256 random bits, so
// a fast hash is enough). The token name is the actor for everything it does.
import { createHash, randomBytes } from 'node:crypto';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { tokens } from '../db/schema';
import { createTokenInput, type CreateTokenResult, type TokenInfo, type TokenScope } from '../api/contract';
import { AtlasError, conflict, notFound, parseInput, type Ctx } from './core';

type Row = typeof tokens.$inferSelect;

export const hashToken = (raw: string) => createHash('sha256').update(raw).digest('hex');

function out(r: Row): TokenInfo {
  return {
    id: r.id,
    name: r.name,
    scope: r.scope as TokenScope,
    lastUsedAt: r.lastUsedAt ? r.lastUsedAt.toISOString() : null,
    revokedAt: r.revokedAt ? r.revokedAt.toISOString() : null,
    createdAt: r.createdAt.toISOString(),
  };
}

export interface TokenPrincipal {
  id: string;
  /** The actor name. */
  name: string;
  scope: TokenScope;
  /**
   * AI mode's short-lived run tokens: false unless the user's own message asked to delete something for good,
   * so purge_node is refused even though the scope is full. Stored tokens leave it unset (allowed).
   */
  purge?: boolean;
}

export function tokenService(ctx: Ctx) {
  return {
    list: async (): Promise<TokenInfo[]> =>
      (await ctx.db.select().from(tokens).orderBy(desc(tokens.createdAt))).map(out),

    async create(raw: unknown): Promise<CreateTokenResult> {
      const input = parseInput(createTokenInput, raw);
      if (input.name.toLowerCase() === 'you') throw new AtlasError('invalid', 400, 'That name is reserved for you');
      const live = await ctx.db.select().from(tokens).where(isNull(tokens.revokedAt));
      if (live.some((t) => t.name.toLowerCase() === input.name.toLowerCase()))
        throw conflict('name_taken', 'A token with that name already exists');
      const secret = `atl_${randomBytes(32).toString('base64url')}`;
      const [row] = await ctx.db
        .insert(tokens)
        .values({ name: input.name, scope: input.scope, hash: hashToken(secret) })
        .returning();
      return { token: out(row!), secret };
    },

    async revoke(id: string): Promise<TokenInfo> {
      const [row] = await ctx.db.select().from(tokens).where(eq(tokens.id, id));
      if (!row) throw notFound('Token not found');
      if (row.revokedAt) return out(row);
      const [u] = await ctx.db.update(tokens).set({ revokedAt: new Date() }).where(eq(tokens.id, id)).returning();
      return out(u!);
    },

    /** The principal for a raw bearer token, or null if it is unknown or revoked. Stamps `last_used`. */
    async authenticate(raw: string): Promise<TokenPrincipal | null> {
      if (!raw || raw.length > 200) return null;
      const [row] = await ctx.db
        .update(tokens)
        .set({ lastUsedAt: new Date() })
        .where(and(eq(tokens.hash, hashToken(raw)), isNull(tokens.revokedAt)))
        .returning();
      return row ? { id: row.id, name: row.name, scope: row.scope as TokenScope } : null;
    },
  };
}
