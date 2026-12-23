import { and, asc, eq } from "drizzle-orm";
import type { z } from "zod";
import type { Executor } from "../db/client.ts";
import { quoteItems, quotes } from "../db/schema.ts";
import type { Context } from "./context.ts";
import { loadCustomer } from "./customers.ts";
import { evaluateEligibility, type Blocker, type Eligibility } from "./eligibility.ts";
import { DomainError, notFound } from "./errors.ts";
import { loadMenuItems } from "./menu.ts";
import { mergeLines, priceCart, type CartLine, type FulfillmentType, type Pricing } from "./pricing.ts";
import { cartSchema, parseInput, quoteCreateSchema } from "./schemas.ts";
import { loadSettings, type Settings } from "./settings.ts";

export type Quote = Pricing & {
  id: string;
  customerId: string;
  fulfillmentType: FulfillmentType;
  createdAt: Date;
};

/** Merges repeated items, then checks again so two lines cannot exceed the limit together. */
export const normalizeCart = (lines: CartLine[]): CartLine[] => parseInput(cartSchema, mergeLines(lines));

/**
 * Applies current settings, menu and time to a cart. Inside a transaction the
 * share locks keep settings and prices fixed until it commits.
 */
export async function assessCart(
  tx: Executor,
  ctx: Context,
  fulfillmentType: FulfillmentType,
  lines: CartLine[],
): Promise<{ settings: Settings; pricing: Pricing; eligibility: Eligibility }> {
  const settings = await loadSettings(tx, ctx.restaurantId, "share");
  const menu = await loadMenuItems(tx, ctx.restaurantId, lines.map((l) => l.menuItemId), "share");
  const pricing = priceCart(lines, menu, fulfillmentType, settings);
  const eligibility = evaluateEligibility({
    settings,
    now: ctx.clock.now(),
    fulfillmentType,
    cart: { items: lines.map((l) => menu.get(l.menuItemId)!), subtotalCents: pricing.subtotalCents },
  });
  return { settings, pricing, eligibility };
}

export const notEligible = (blockers: Blocker[]) =>
  new DomainError("rejected", "order_not_eligible", blockers.map((b) => b.message).join(" "), { blockers });

export async function createQuote(ctx: Context, input: z.input<typeof quoteCreateSchema>): Promise<Quote> {
  const { customerId, fulfillmentType, items } = parseInput(quoteCreateSchema, input);
  const lines = normalizeCart(items);
  return ctx.db.transaction(async (tx) => {
    await loadCustomer(tx, ctx.restaurantId, customerId);
    const { pricing, eligibility } = await assessCart(tx, ctx, fulfillmentType, lines);
    if (eligibility.blockers.length > 0) throw notEligible(eligibility.blockers);
    return insertQuote(tx, ctx, { customerId, fulfillmentType }, pricing);
  });
}

export async function insertQuote(
  tx: Executor,
  ctx: Context,
  target: { customerId: string; fulfillmentType: FulfillmentType },
  pricing: Pricing,
): Promise<Quote> {
  const { items, ...amounts } = pricing;
  const id = crypto.randomUUID();
  const createdAt = ctx.clock.now();
  await tx.insert(quotes).values({ id, restaurantId: ctx.restaurantId, ...target, ...amounts, createdAt });
  await tx.insert(quoteItems).values(
    items.map((item, index) => ({ ...item, restaurantId: ctx.restaurantId, quoteId: id, lineNumber: index + 1 })),
  );
  return { id, ...target, ...pricing, createdAt };
}

export async function loadQuote(
  db: Executor,
  restaurantId: string,
  id: string,
  lock?: "update",
): Promise<Quote> {
  const query = db.select().from(quotes).where(and(eq(quotes.restaurantId, restaurantId), eq(quotes.id, id)));
  const [row] = await (lock ? query.for(lock) : query);
  if (!row) throw notFound("quote");
  const items = await db
    .select({
      menuItemId: quoteItems.menuItemId,
      name: quoteItems.name,
      unitPriceCents: quoteItems.unitPriceCents,
      quantity: quoteItems.quantity,
      lineTotalCents: quoteItems.lineTotalCents,
    })
    .from(quoteItems)
    .where(eq(quoteItems.quoteId, id))
    .orderBy(asc(quoteItems.lineNumber));
  const { restaurantId: _, ...quote } = row;
  return { ...quote, items };
}
