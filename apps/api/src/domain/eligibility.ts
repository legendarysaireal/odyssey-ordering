import { isOpenAt, toLocalTime, fromMinutes } from "./hours.ts";
import { formatAmount, type Cents } from "./money.ts";
import type { FulfillmentType } from "./pricing.ts";
import type { Settings } from "./settings.ts";

export type BlockerCode =
  | "ordering_disabled"
  | "pickup_disabled"
  | "delivery_disabled"
  | "outside_opening_hours"
  | "item_unavailable"
  | "no_available_items"
  | "below_minimum";

export interface Blocker {
  code: BlockerCode;
  message: string;
  details: Record<string, unknown>;
}

export interface Eligibility {
  /** now + preparation time, the instant tested against opening hours. */
  fulfillmentAt: Date;
  blockers: Blocker[];
}

/**
 * The one definition of whether an order can be placed. Quotes, submissions and
 * the agent's diagnosis all call it, so they cannot disagree. It returns every
 * blocker, because fixing only the first would leave customers still stuck.
 */
export function evaluateEligibility(input: {
  settings: Settings;
  now: Date;
  fulfillmentType: FulfillmentType;
  /** Omitted when asking about the restaurant in general, not about a cart. */
  cart?: { items: { id: string; name: string; available: boolean }[]; subtotalCents: Cents };
}): Eligibility {
  const { settings, now, fulfillmentType, cart } = input;
  const blockers: Blocker[] = [];
  const fulfillmentAt = new Date(now.getTime() + settings.preparationMinutes * 60_000);

  if (!settings.acceptingOrders) {
    blockers.push({ code: "ordering_disabled", message: "The restaurant is not accepting orders.", details: {} });
  }
  if (fulfillmentType === "pickup" && !settings.pickupEnabled) {
    blockers.push({ code: "pickup_disabled", message: "Pickup is turned off.", details: {} });
  }
  if (fulfillmentType === "delivery" && !settings.deliveryEnabled) {
    blockers.push({ code: "delivery_disabled", message: "Delivery is turned off.", details: {} });
  }
  if (!isOpenAt(settings.weeklyHours, settings.timezone, fulfillmentAt)) {
    const local = toLocalTime(fulfillmentAt, settings.timezone);
    blockers.push({
      code: "outside_opening_hours",
      message: `An order placed now would be ready ${local.weekday} at ${fromMinutes(local.minute)} local time, outside opening hours.`,
      details: {
        localWeekday: local.weekday,
        localTime: fromMinutes(local.minute),
        timezone: settings.timezone,
        windowThatDay: settings.weeklyHours[local.weekday],
      },
    });
  }
  if (cart) {
    for (const item of cart.items.filter((i) => !i.available)) {
      blockers.push({
        code: "item_unavailable",
        message: `${item.name} is unavailable.`,
        details: { menuItemId: item.id, name: item.name },
      });
    }
    const minimumCents = minimumFor(settings, fulfillmentType);
    if (cart.subtotalCents < minimumCents) {
      blockers.push({
        code: "below_minimum",
        message: `The subtotal ${formatAmount(cart.subtotalCents)} is below the ${fulfillmentType} minimum of ${formatAmount(minimumCents)}.`,
        details: { subtotalCents: cart.subtotalCents, minimumCents },
      });
    }
  }
  return { fulfillmentAt, blockers };
}

export function minimumFor(settings: Settings, fulfillmentType: FulfillmentType): Cents {
  return fulfillmentType === "pickup" ? settings.pickupMinimumCents : settings.deliveryMinimumCents;
}
