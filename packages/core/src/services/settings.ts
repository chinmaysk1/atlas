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
    updatedAt: r.updatedAt.toISOString(),
  };
}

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
