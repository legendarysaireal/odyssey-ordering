import type { Cents } from "./money.ts";

export type FulfillmentType = "pickup" | "delivery";

export interface CartLine {
  menuItemId: string;
  quantity: number;
}

export interface PricedLine {
  menuItemId: string;
  name: string;
  unitPriceCents: Cents;
  quantity: number;
  lineTotalCents: Cents;
}

export interface Pricing {
  items: PricedLine[];
  subtotalCents: Cents;
  deliveryFeeCents: Cents;
  totalCents: Cents;
}

/** Combines repeated items, keeping the order in which they first appear. */
export function mergeLines(lines: CartLine[]): CartLine[] {
  const quantities = new Map<string, number>();
  for (const line of lines) {
    quantities.set(line.menuItemId, (quantities.get(line.menuItemId) ?? 0) + line.quantity);
  }
  return [...quantities].map(([menuItemId, quantity]) => ({ menuItemId, quantity }));
}

export function priceCart(
  lines: CartLine[],
  menu: ReadonlyMap<string, { name: string; priceCents: Cents }>,
  fulfillmentType: FulfillmentType,
  settings: { deliveryFeeCents: Cents },
): Pricing {
  const items = lines.map((line) => {
    const item = menu.get(line.menuItemId);
    if (!item) throw new Error(`menu item ${line.menuItemId} was not loaded`);
    return {
      menuItemId: line.menuItemId,
      name: item.name,
      unitPriceCents: item.priceCents,
      quantity: line.quantity,
      lineTotalCents: item.priceCents * line.quantity,
    };
  });
  const subtotalCents = items.reduce((sum, item) => sum + item.lineTotalCents, 0);
  const deliveryFeeCents = fulfillmentType === "delivery" ? settings.deliveryFeeCents : 0;
  return { items, subtotalCents, deliveryFeeCents, totalCents: subtotalCents + deliveryFeeCents };
}

export interface PriceChange {
  what: "item_price" | "delivery_fee" | "total";
  menuItemId?: string;
  name?: string;
  quotedCents: Cents;
  currentCents: Cents;
}

/**
 * Lists every amount that differs. Changes that cancel out in the total are
 * still reported, because the customer would be paying different prices.
 */
export function comparePricing(quoted: Pricing, current: Pricing): PriceChange[] {
  const changes: PriceChange[] = [];
  for (const item of current.items) {
    const before = quoted.items.find((q) => q.menuItemId === item.menuItemId);
    if (before && before.unitPriceCents !== item.unitPriceCents) {
      changes.push({
        what: "item_price",
        menuItemId: item.menuItemId,
        name: item.name,
        quotedCents: before.unitPriceCents,
        currentCents: item.unitPriceCents,
      });
    }
  }
  if (quoted.deliveryFeeCents !== current.deliveryFeeCents) {
    changes.push({
      what: "delivery_fee",
      quotedCents: quoted.deliveryFeeCents,
      currentCents: current.deliveryFeeCents,
    });
  }
  if (quoted.totalCents !== current.totalCents) {
    changes.push({ what: "total", quotedCents: quoted.totalCents, currentCents: current.totalCents });
  }
  return changes;
}
