import { eq } from 'drizzle-orm';
import { appSettings } from '../db/schema';
import { settingsPatch, type Settings } from '../api/contract';
import { MAX_REMINDERS, normalizeReminders } from '../due';
import { badRequest, parseInput, transact, type Ctx, type Exec } from './core';

function out(r: typeof appSettings.$inferSelect): Settings {
  return {
    palette: r.palette as Settings['palette'],
    primary: r.primaryColor,
    secondary: r.secondaryColor,
    placeView: 'cards', // UI6b: the side-sheet mode was removed
    theme: r.theme as Settings['theme'],
    islandStyle: r.islandStyle,
    islandCustom: (r.islandCustom as Settings['islandCustom']) ?? null,
    timeZone: r.timeZone,
    allDayReminderTime: r.allDayReminderTime,
    defaultReminders: [...r.defaultReminders],
    emailBackup: r.emailBackup,
    updatedAt: r.updatedAt.toISOString(),
  };
}

/** Default reminders as stored: unique, ascending, at most 2 (whole days are enough for all-day dues, which round down). */
function defaultsOf(list: number[]): number[] {
  const out = normalizeReminders(list, false);
  if (out.length > MAX_REMINDERS) throw badRequest('invalid', `At most ${MAX_REMINDERS} default reminders`);
  return out;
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
            ...(patch.theme ? { theme: patch.theme } : {}),
            ...(patch.islandStyle ? { islandStyle: patch.islandStyle } : {}),
            ...(patch.islandCustom !== undefined ? { islandCustom: patch.islandCustom ? lower(patch.islandCustom) : null } : {}),
            ...(patch.timeZone ? { timeZone: patch.timeZone } : {}),
            ...(patch.allDayReminderTime ? { allDayReminderTime: patch.allDayReminderTime } : {}),
            ...(patch.defaultReminders ? { defaultReminders: defaultsOf(patch.defaultReminders) } : {}),
            ...(patch.emailBackup !== undefined ? { emailBackup: patch.emailBackup } : {}),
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
