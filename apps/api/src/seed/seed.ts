import { getTableName, is, sql } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import type { Executor } from "../db/client.ts";
import * as schema from "../db/schema.ts";
import { sha256 } from "../domain/hash.ts";
import { toMinutes, WEEKDAYS } from "../domain/hours.ts";
import { RESTAURANTS } from "./data.ts";

const SEEDED_AT = new Date("2026-12-01T09:00:00Z");
const STEP_MS = 8 * 60_000;

/** Empties every table. */
export async function clear(db: Executor): Promise<void> {
  const tables = Object.values(schema).filter((value) => is(value, PgTable));
  await db.execute(sql.raw(`truncate ${tables.map((t) => `"${getTableName(t as PgTable)}"`).join(", ")}`));
}

/** Replaces all data with the demo data. */
export async function seed(db: Executor): Promise<void> {
  await db.transaction(async (tx) => {
    await clear(tx);
    for (const r of RESTAURANTS) {
      const restaurantId = r.id;
      await tx.insert(schema.restaurants).values({ id: r.id, name: r.name, createdAt: SEEDED_AT });
      for (const t of r.tokens) {
        await tx
          .insert(schema.apiTokens)
          .values({ id: t.id, restaurantId, label: t.label, tokenHash: await sha256(t.token) });
      }
      const { weeklyHours, ...settings } = r.settings;
      await tx.insert(schema.restaurantSettings).values({ ...settings, restaurantId, updatedAt: SEEDED_AT });
      await tx.insert(schema.openingWindows).values(
        WEEKDAYS.flatMap((day, index) => {
          const w = weeklyHours[day];
          return w
            ? [{ restaurantId, weekday: index + 1, opensMinute: toMinutes(w.opens), closesMinute: toMinutes(w.closes) }]
            : [];
        }),
      );
      const stamps = { restaurantId, createdAt: SEEDED_AT };
      await tx.insert(schema.menuItems).values(r.menu.map((m) => ({ ...m, ...stamps, updatedAt: SEEDED_AT })));
      await tx.insert(schema.customers).values(r.customers.map((c) => ({ ...c, ...stamps })));

      for (const order of r.orders) {
        const placedAt = new Date(order.placedAt);
        const at = (step: number) => new Date(placedAt.getTime() + step * STEP_MS);
        const lines = order.items.map((item, index) => ({
          ...item,
          restaurantId,
          lineNumber: index + 1,
          lineTotalCents: item.unitPriceCents * item.quantity,
        }));
        const subtotalCents = lines.reduce((sum, line) => sum + line.lineTotalCents, 0);
        const shared = {
          restaurantId,
          customerId: order.customerId,
          fulfillmentType: order.type,
          subtotalCents,
          deliveryFeeCents: order.feeCents,
          totalCents: subtotalCents + order.feeCents,
          createdAt: placedAt,
        };
        // Quotes share the last digits of their order's id.
        const quoteId = order.id.replace("-8000-0004", "-8000-0005");
        await tx.insert(schema.quotes).values({ ...shared, id: quoteId });
        await tx.insert(schema.quoteItems).values(lines.map((line) => ({ ...line, quoteId })));
        await tx.insert(schema.orders).values({
          ...shared,
          id: order.id,
          quoteId,
          status: order.actions.at(-1)?.to ?? order.initial,
          note: order.note ?? "",
          estimatedReadyAt: new Date(placedAt.getTime() + r.settings.preparationMinutes * 60_000),
          idempotencyKey: `seed-${order.id}`,
          requestHash: "seed",
          version: order.actions.length + 1,
          updatedAt: at(order.actions.length),
        });
        await tx.insert(schema.orderItems).values(lines.map((line) => ({ ...line, orderId: order.id })));
        const actor = r.tokens[0]!.label;
        const event = { restaurantId, orderId: order.id, actor };
        await tx.insert(schema.orderEvents).values([
          { ...event, version: 1, type: "created", toStatus: order.initial, createdAt: placedAt },
          ...order.actions.map((a, index) => ({
            ...event,
            version: index + 2,
            type: a.action,
            fromStatus: order.actions[index - 1]?.to ?? order.initial,
            toStatus: a.to,
            reason: a.reason ?? null,
            createdAt: at(index + 1),
          })),
        ]);
      }
    }
  });
}
