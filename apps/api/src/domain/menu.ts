import { and, asc, eq, inArray } from "drizzle-orm";
import type { z } from "zod";
import type { Executor } from "../db/client.ts";
import { menuItems } from "../db/schema.ts";
import type { Context } from "./context.ts";
import { DomainError, notFound } from "./errors.ts";
import { menuItemCreateSchema, menuItemPatchSchema, parseInput } from "./schemas.ts";

export type MenuItem = typeof menuItems.$inferSelect;

export const listMenuItems = (ctx: Context): Promise<MenuItem[]> =>
  ctx.db
    .select()
    .from(menuItems)
    .where(eq(menuItems.restaurantId, ctx.restaurantId))
    .orderBy(asc(menuItems.name), asc(menuItems.id));

/**
 * Loads the named items, or fails if any is missing or belongs to another
 * restaurant. Locks are taken in id order so parallel orders cannot deadlock.
 */
export async function loadMenuItems(
  db: Executor,
  restaurantId: string,
  ids: string[],
  lock?: "share",
): Promise<Map<string, MenuItem>> {
  const query = db
    .select()
    .from(menuItems)
    .where(and(eq(menuItems.restaurantId, restaurantId), inArray(menuItems.id, ids)))
    .orderBy(asc(menuItems.id));
  const found = new Map((await (lock ? query.for(lock) : query)).map((item) => [item.id, item]));
  if (ids.some((id) => !found.has(id))) throw notFound("menu_item");
  return found;
}

export async function createMenuItem(
  ctx: Context,
  input: z.input<typeof menuItemCreateSchema>,
): Promise<MenuItem> {
  const values = parseInput(menuItemCreateSchema, input);
  const now = ctx.clock.now();
  const [item] = await ctx.db
    .insert(menuItems)
    .values({ ...values, id: crypto.randomUUID(), restaurantId: ctx.restaurantId, createdAt: now, updatedAt: now })
    .returning();
  return item!;
}

export async function updateMenuItem(
  ctx: Context,
  id: string,
  input: z.input<typeof menuItemPatchSchema>,
): Promise<MenuItem> {
  const { expectedVersion, ...patch } = parseInput(menuItemPatchSchema, input);
  return ctx.db.transaction(async (tx) => {
    const mine = and(eq(menuItems.restaurantId, ctx.restaurantId), eq(menuItems.id, id));
    const [current] = await tx.select().from(menuItems).where(mine).for("update");
    if (!current) throw notFound("menu_item");
    if (current.version !== expectedVersion) {
      const { restaurantId: _, ...visible } = current;
      throw new DomainError(
        "conflict",
        "version_conflict",
        `This item is at version ${current.version}, but the change was based on version ${expectedVersion}.`,
        { expectedVersion, currentVersion: current.version, current: visible },
      );
    }
    const [updated] = await tx
      .update(menuItems)
      .set({ ...patch, version: current.version + 1, updatedAt: ctx.clock.now() })
      .where(mine)
      .returning();
    return updated!;
  });
}
