import { and, asc, desc, eq, gt } from "drizzle-orm";
import type { z } from "zod";
import type { Executor } from "../db/client.ts";
import { customers, orderEvents, orderItems, orders } from "../db/schema.ts";
import type { Context } from "./context.ts";
import { DomainError, notFound } from "./errors.ts";
import { sha256 } from "./hash.ts";
import { allowedActions, initialStatus, nextStatus, type OrderAction, type OrderStatus } from "./lifecycle.ts";
import { comparePricing, type PricedLine, type PriceChange } from "./pricing.ts";
import { assessCart, insertQuote, loadQuote, notEligible, type Quote } from "./quotes.ts";
import {
  idempotencyKeySchema,
  orderActionInputSchema,
  orderSubmitSchema,
  parseInput,
} from "./schemas.ts";

type OrderRow = typeof orders.$inferSelect;
export type OrderSummary = Omit<OrderRow, "restaurantId" | "idempotencyKey" | "requestHash"> & {
  customerName: string;
  allowedActions: OrderAction[];
};
export type OrderEvent = Omit<typeof orderEvents.$inferSelect, "restaurantId" | "orderId">;
export type OrderDetail = OrderSummary & { items: PricedLine[]; history: OrderEvent[] };

/**
 * Turns a quote into exactly one order.
 *
 * Only a created order uses up an idempotency key. A rejected attempt leaves the
 * key free, so the client can correct the problem and send it again.
 */
export async function submitOrder(
  ctx: Context,
  input: z.input<typeof orderSubmitSchema>,
  key: string,
): Promise<{ order: OrderDetail; replayed: boolean }> {
  const { quoteId, note } = parseInput(orderSubmitSchema, input);
  const idempotencyKey = parseInput(idempotencyKeySchema, key);
  const requestHash = await sha256(JSON.stringify([quoteId, note]));

  const outcome = await ctx.db.transaction(async (tx): Promise<
    | { kind: "created" | "replayed"; orderId: string }
    | { kind: "changed"; quoted: Quote; current: Quote; changes: PriceChange[] }
  > => {
    const existing = await findByKey(tx, ctx.restaurantId, idempotencyKey, requestHash);
    if (existing) return { kind: "replayed", orderId: existing };

    const quoted = await loadQuote(tx, ctx.restaurantId, quoteId, "update");
    // A parallel retry may have waited for that lock while the first one finished.
    const finished = await findByKey(tx, ctx.restaurantId, idempotencyKey, requestHash);
    if (finished) return { kind: "replayed", orderId: finished };

    const [used] = await tx.select({ id: orders.id }).from(orders).where(eq(orders.quoteId, quoteId));
    if (used) {
      throw new DomainError("conflict", "quote_already_used", "This quote already became an order.", {
        orderId: used.id,
      });
    }

    const { customerId, fulfillmentType } = quoted;
    const { settings, pricing, eligibility } = await assessCart(tx, ctx, fulfillmentType, quoted.items);
    if (eligibility.blockers.length > 0) throw notEligible(eligibility.blockers);

    const changes = comparePricing(quoted, pricing);
    if (changes.length > 0) {
      // Returned, not thrown, so that the fresh quote is committed.
      const current = await insertQuote(tx, ctx, { customerId, fulfillmentType }, pricing);
      return { kind: "changed", quoted, current, changes };
    }

    const now = ctx.clock.now();
    const id = crypto.randomUUID();
    const status = initialStatus(settings.autoAccept);
    const inserted = await tx
      .insert(orders)
      .values({
        id,
        restaurantId: ctx.restaurantId,
        customerId,
        quoteId,
        fulfillmentType,
        status,
        subtotalCents: pricing.subtotalCents,
        deliveryFeeCents: pricing.deliveryFeeCents,
        totalCents: pricing.totalCents,
        note,
        estimatedReadyAt: eligibility.fulfillmentAt,
        idempotencyKey,
        requestHash,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing({ target: [orders.restaurantId, orders.idempotencyKey] })
      .returning({ id: orders.id });
    if (inserted.length === 0) {
      // Another quote was submitted with this key at the same moment and won.
      const winner = await findByKey(tx, ctx.restaurantId, idempotencyKey, requestHash);
      if (!winner) throw new Error("idempotency key conflict without a matching order");
      return { kind: "replayed", orderId: winner };
    }
    await tx.insert(orderItems).values(
      pricing.items.map((item, index) => ({
        ...item,
        restaurantId: ctx.restaurantId,
        orderId: id,
        lineNumber: index + 1,
      })),
    );
    await tx.insert(orderEvents).values({
      restaurantId: ctx.restaurantId,
      orderId: id,
      version: 1,
      type: "created",
      toStatus: status,
      actor: ctx.actor,
      createdAt: now,
    });
    return { kind: "created", orderId: id };
  });

  if (outcome.kind === "changed") {
    throw new DomainError(
      "conflict",
      "quote_changed",
      "Prices changed since this quote. Review the new quote and submit it to continue.",
      { changes: outcome.changes, quoted: outcome.quoted, current: outcome.current },
    );
  }
  return { order: await getOrder(ctx, outcome.orderId), replayed: outcome.kind === "replayed" };
}

async function findByKey(
  db: Executor,
  restaurantId: string,
  idempotencyKey: string,
  requestHash: string,
): Promise<string | null> {
  const [row] = await db
    .select({ id: orders.id, requestHash: orders.requestHash })
    .from(orders)
    .where(and(eq(orders.restaurantId, restaurantId), eq(orders.idempotencyKey, idempotencyKey)));
  if (!row) return null;
  if (row.requestHash !== requestHash) {
    throw new DomainError(
      "conflict",
      "idempotency_conflict",
      "This idempotency key was already used for a different order request.",
      { orderId: row.id },
    );
  }
  return row.id;
}

export async function listOrders(
  ctx: Context,
  filter: { status?: OrderStatus; limit?: number } = {},
): Promise<OrderSummary[]> {
  const rows = await ctx.db
    .select({ order: orders, customerName: customers.name })
    .from(orders)
    .innerJoin(customers, eq(customers.id, orders.customerId))
    .where(
      and(
        eq(orders.restaurantId, ctx.restaurantId),
        filter.status ? eq(orders.status, filter.status) : undefined,
      ),
    )
    .orderBy(desc(orders.createdAt), desc(orders.id))
    .limit(filter.limit ?? 50);
  return rows.map(({ order, customerName }) => summarize(order, customerName));
}

export async function getOrder(ctx: Context, id: string): Promise<OrderDetail> {
  const [row] = await ctx.db
    .select({ order: orders, customerName: customers.name })
    .from(orders)
    .innerJoin(customers, eq(customers.id, orders.customerId))
    .where(and(eq(orders.restaurantId, ctx.restaurantId), eq(orders.id, id)));
  if (!row) throw notFound("order");
  const items = await ctx.db
    .select({
      menuItemId: orderItems.menuItemId,
      name: orderItems.name,
      unitPriceCents: orderItems.unitPriceCents,
      quantity: orderItems.quantity,
      lineTotalCents: orderItems.lineTotalCents,
    })
    .from(orderItems)
    .where(eq(orderItems.orderId, id))
    .orderBy(asc(orderItems.lineNumber));
  // Bounded by the version just read, so history never runs ahead of the status.
  const history = (await loadEvents(ctx.db, id)).filter((event) => event.version <= row.order.version);
  return { ...summarize(row.order, row.customerName), items, history };
}

function summarize(row: OrderRow, customerName: string): OrderSummary {
  const { restaurantId: _r, idempotencyKey: _k, requestHash: _h, ...order } = row;
  return { ...order, customerName, allowedActions: allowedActions(order.status) };
}

const loadEvents = (db: Executor, orderId: string, afterVersion = 0): Promise<OrderEvent[]> =>
  db
    .select({
      version: orderEvents.version,
      type: orderEvents.type,
      fromStatus: orderEvents.fromStatus,
      toStatus: orderEvents.toStatus,
      actor: orderEvents.actor,
      reason: orderEvents.reason,
      proposalId: orderEvents.proposalId,
      createdAt: orderEvents.createdAt,
    })
    .from(orderEvents)
    .where(and(eq(orderEvents.orderId, orderId), gt(orderEvents.version, afterVersion)))
    .orderBy(asc(orderEvents.version));

/** Throws if the action is not valid right now. Shared by execution and proposals. */
export function planOrderAction(status: OrderStatus, action: OrderAction): OrderStatus {
  const next = nextStatus(status, action);
  if (next) return next;
  throw new DomainError("conflict", "invalid_transition", `An order that is ${status} cannot take the action ${action}.`, {
    status,
    action,
    allowedActions: allowedActions(status),
  });
}

/** Status, version and history row change together or not at all. */
export async function applyOrderAction(
  ctx: Context,
  id: string,
  input: z.input<typeof orderActionInputSchema>,
): Promise<OrderDetail> {
  const { action, expectedVersion, reason } = parseInput(orderActionInputSchema, input);
  return ctx.db.transaction(async (tx) => {
    const mine = and(eq(orders.restaurantId, ctx.restaurantId), eq(orders.id, id));
    const [order] = await tx.select().from(orders).where(mine).for("update");
    if (!order) throw notFound("order");
    if (order.version !== expectedVersion) {
      throw new DomainError(
        "conflict",
        "version_conflict",
        `The order is ${order.status} at version ${order.version}, but this action was based on version ${expectedVersion}. Review it and try again.`,
        {
          expectedVersion,
          currentVersion: order.version,
          current: await getOrder({ ...ctx, db: tx }, id),
          changesSince: await loadEvents(tx, id, expectedVersion),
        },
      );
    }
    const toStatus = planOrderAction(order.status, action);
    const now = ctx.clock.now();
    const version = order.version + 1;
    await tx.update(orders).set({ status: toStatus, version, updatedAt: now }).where(mine);
    await tx.insert(orderEvents).values({
      restaurantId: ctx.restaurantId,
      orderId: id,
      version,
      type: action,
      fromStatus: order.status,
      toStatus,
      actor: ctx.actor,
      reason: reason ?? null,
      proposalId: ctx.proposalId ?? null,
      createdAt: now,
    });
    return getOrder({ ...ctx, db: tx }, id);
  });
}
