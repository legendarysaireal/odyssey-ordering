import { and, asc, eq, gt } from "drizzle-orm";
import type { z } from "zod";
import type { Executor } from "../db/client.ts";
import { openingWindows, restaurantSettings, settingsChanges } from "../db/schema.ts";
import type { Context } from "./context.ts";
import { DomainError, notFound } from "./errors.ts";
import { fromMinutes, toMinutes, WEEKDAYS, type WeeklyHours } from "./hours.ts";
import {
  expectedVersionSchema,
  parseInput,
  settingsPatchSchema,
  settingsValuesSchema,
  type SettingsPatch,
} from "./schemas.ts";

export type SettingsValues = z.infer<typeof settingsValuesSchema>;
export type Settings = SettingsValues & { version: number; updatedAt: Date };
export type SettingsChange = Record<string, { before: unknown; after: unknown }>;

/**
 * Reads settings and hours. Both live behind the settings row's lock and
 * version, so locking that row is enough to keep them consistent.
 */
export async function loadSettings(
  db: Executor,
  restaurantId: string,
  lock?: "share" | "update",
): Promise<Settings> {
  const query = db.select().from(restaurantSettings).where(eq(restaurantSettings.restaurantId, restaurantId));
  const [row] = await (lock ? query.for(lock) : query);
  if (!row) throw notFound("restaurant");
  const windows = await db.select().from(openingWindows).where(eq(openingWindows.restaurantId, restaurantId));

  const weeklyHours = Object.fromEntries(WEEKDAYS.map((day) => [day, null])) as WeeklyHours;
  for (const w of windows) {
    weeklyHours[WEEKDAYS[w.weekday - 1]!] = {
      opens: fromMinutes(w.opensMinute),
      closes: fromMinutes(w.closesMinute),
    };
  }
  const { restaurantId: _, ...values } = row;
  return { ...values, weeklyHours };
}

/**
 * A consistent read of settings outside a larger transaction. The share lock
 * stops an update landing between the settings row and the hours.
 */
export const getSettings = (ctx: Context): Promise<Settings> =>
  ctx.db.transaction((tx) => loadSettings(tx, ctx.restaurantId, "share"));

/** Merges a patch into the current values and lists what really changes. Writes nothing. */
export function planSettingsChange(
  current: Settings,
  input: SettingsPatch,
): { next: SettingsValues; changes: SettingsChange } {
  const { weeklyHours, ...fields } = parseInput(settingsPatchSchema, input);
  const { version: _v, updatedAt: _u, ...before } = current;
  const defined = <T extends object>(o: T) =>
    Object.fromEntries(Object.entries(o).filter(([, value]) => value !== undefined));
  const next = parseInput(settingsValuesSchema, {
    ...before,
    ...defined(fields),
    weeklyHours: { ...before.weeklyHours, ...defined(weeklyHours ?? {}) },
  });

  const changes: SettingsChange = {};
  const compare = (name: string, a: unknown, b: unknown) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) changes[name] = { before: a, after: b };
  };
  for (const key of Object.keys(next) as (keyof SettingsValues)[]) {
    if (key !== "weeklyHours") compare(key, before[key], next[key]);
  }
  for (const day of WEEKDAYS) {
    const [a, b] = [before.weeklyHours[day], next.weeklyHours[day]];
    compare(`weeklyHours.${day}`, a && `${a.opens}-${a.closes}`, b && `${b.opens}-${b.closes}`);
  }
  return { next, changes };
}

/**
 * All or nothing. The row lock makes simultaneous writers queue, and the version
 * check then refuses the one whose view is out of date.
 */
export async function updateSettings(
  ctx: Context,
  input: { patch: SettingsPatch; expectedVersion: number },
): Promise<Settings> {
  const patch = parseInput(settingsPatchSchema, input.patch);
  const expectedVersion = parseInput(expectedVersionSchema, input.expectedVersion);

  return ctx.db.transaction(async (tx) => {
    const current = await loadSettings(tx, ctx.restaurantId, "update");
    if (current.version !== expectedVersion) {
      throw await settingsConflict(tx, ctx.restaurantId, current, expectedVersion);
    }
    const { next, changes } = planSettingsChange(current, patch);
    if (Object.keys(changes).length === 0) return current;

    const now = ctx.clock.now();
    const version = current.version + 1;
    const { weeklyHours, ...columns } = next;
    await tx
      .update(restaurantSettings)
      .set({ ...columns, version, updatedAt: now })
      .where(eq(restaurantSettings.restaurantId, ctx.restaurantId));

    if (WEEKDAYS.some((day) => `weeklyHours.${day}` in changes)) {
      await tx.delete(openingWindows).where(eq(openingWindows.restaurantId, ctx.restaurantId));
      const windows = WEEKDAYS.flatMap((day, index) => {
        const w = weeklyHours[day];
        return w
          ? [{
              restaurantId: ctx.restaurantId,
              weekday: index + 1,
              opensMinute: toMinutes(w.opens),
              closesMinute: toMinutes(w.closes),
            }]
          : [];
      });
      if (windows.length > 0) await tx.insert(openingWindows).values(windows);
    }
    await tx.insert(settingsChanges).values({
      restaurantId: ctx.restaurantId,
      version,
      actor: ctx.actor,
      changes,
      proposalId: ctx.proposalId ?? null,
      createdAt: now,
    });
    return { ...next, version, updatedAt: now };
  });
}

async function settingsConflict(
  db: Executor,
  restaurantId: string,
  current: Settings,
  expectedVersion: number,
): Promise<DomainError> {
  const changesSince = await db
    .select({
      version: settingsChanges.version,
      actor: settingsChanges.actor,
      changes: settingsChanges.changes,
      createdAt: settingsChanges.createdAt,
    })
    .from(settingsChanges)
    .where(and(eq(settingsChanges.restaurantId, restaurantId), gt(settingsChanges.version, expectedVersion)))
    .orderBy(asc(settingsChanges.version));
  return new DomainError(
    "conflict",
    "version_conflict",
    `Settings are at version ${current.version}, but this change was based on version ${expectedVersion}. Review the current values and try again.`,
    { expectedVersion, currentVersion: current.version, current, changesSince },
  );
}
