import type { Context } from "./context.ts";
import { evaluateEligibility, minimumFor, type Blocker } from "./eligibility.ts";
import { fromMinutes, toLocalTime, type LocalTime } from "./hours.ts";
import { listMenuItems } from "./menu.ts";
import type { CartLine, FulfillmentType } from "./pricing.ts";
import { assessCart, normalizeCart } from "./quotes.ts";
import { loadSettings, type Settings } from "./settings.ts";

export interface Diagnosis {
  fulfillmentType: FulfillmentType;
  canOrder: boolean;
  /** Everything that stops an order, from the same rules a submission runs. */
  blockers: Blocker[];
  localTimeNow: string;
  earliestFulfillmentLocal: string;
  timezone: string;
  /** Applies to each cart. Not a blocker by itself. */
  minimumSubtotalCents: number;
  unavailableItems: string[];
}

const describe = (t: LocalTime) => `${t.weekday} ${fromMinutes(t.minute)}`;

/** Answers "why can't customers order?" for the restaurant, or for one cart. */
export async function diagnoseOrdering(
  ctx: Context,
  fulfillmentType: FulfillmentType,
  cart?: CartLine[],
): Promise<Diagnosis> {
  return ctx.db.transaction(async (tx) => {
    const settings: Settings = await loadSettings(tx, ctx.restaurantId, "share");
    const now = ctx.clock.now();
    const menu = await listMenuItems({ ...ctx, db: tx });
    const { blockers, fulfillmentAt } = cart
      ? (await assessCart(tx, ctx, fulfillmentType, normalizeCart(cart))).eligibility
      : evaluateEligibility({ settings, now, fulfillmentType });
    if (!menu.some((item) => item.available)) {
      blockers.push({ code: "no_available_items", message: "No menu item is available.", details: {} });
    }
    return {
      fulfillmentType,
      canOrder: blockers.length === 0,
      blockers,
      localTimeNow: describe(toLocalTime(now, settings.timezone)),
      earliestFulfillmentLocal: describe(toLocalTime(fulfillmentAt, settings.timezone)),
      timezone: settings.timezone,
      minimumSubtotalCents: minimumFor(settings, fulfillmentType),
      unavailableItems: menu.filter((item) => !item.available).map((item) => item.name),
    };
  });
}
