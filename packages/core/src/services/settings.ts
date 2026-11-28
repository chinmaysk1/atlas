import { eq } from 'drizzle-orm';
import { appSettings } from '../db/schema';
import { settingsPatch, type Settings } from '../api/contract';
import { parseInput, transact, type Ctx, type Exec } from './core';

function out(r: typeof appSettings.$inferSelect): Settings {
  return {
    palette: r.palette as Settings['palette'],
    primary: r.primaryColor,
    secondary: r.secondaryColor,
    placeView: r.placeView as Settings['placeView'],
    theme: r.theme as Settings['theme'],
    islandStyle: r.islandStyle,
    islandCustom: (r.islandCustom as Settings['islandCustom']) ?? null,
    updatedAt: r.updatedAt.toISOString(),
  };
}

const lower = (c: NonNullable<Settings['islandCustom']>) => Object.fromEntries(Object.entries(c).map(([k, v]) => [k, v.toLowerCase()])) as NonNullable<Settings['islandCustom']>;

export async function getSettings(x: Exec): Promise<Settings> {
  const [r] = await x.select().from(appSettings).where(eq(appSettings.id, 1));
  if (r) return out(r);
  const [made] = await x.insert(appSettings).values({ id: 1 }).onConflictDoNothing().returning();
  return out(made ?? (await x.select().from(appSettings).where(eq(appSettings.id, 1)))[0]!);
}

export function settingsService(ctx: Ctx) {
  return {
    get: () => getSettings(ctx.db),
    put: (raw: unknown, actor = 'you') =>
      transact(ctx, actor, async (t) => {
        const patch = parseInput(settingsPatch, raw);
        await getSettings(t.tx);
        const [r] = await t.tx
          .update(appSettings)
          .set({
            ...(patch.palette ? { palette: patch.palette } : {}),
            ...(patch.primary ? { primaryColor: patch.primary.toLowerCase() } : {}),
            ...(patch.secondary ? { secondaryColor: patch.secondary.toLowerCase() } : {}),
            ...(patch.placeView ? { placeView: patch.placeView } : {}),
            ...(patch.theme ? { theme: patch.theme } : {}),
            ...(patch.islandStyle ? { islandStyle: patch.islandStyle } : {}),
            ...(patch.islandCustom !== undefined ? { islandCustom: patch.islandCustom ? lower(patch.islandCustom) : null } : {}),
            updatedAt: t.now,
          })
          .where(eq(appSettings.id, 1))
          .returning();
        const s = out(r!);
        t.events.push({ type: 'settings', settings: s });
        return s;
      }),
  };
}
