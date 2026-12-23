import { describe, expect, it } from "vitest";
import { orderAction, orderStatus } from "../../src/db/schema.ts";
import { allowedActions, nextStatus, type OrderAction, type OrderStatus } from "../../src/domain/lifecycle.ts";
import { formatAmount, parseAmount } from "../../src/domain/money.ts";
import { comparePricing, mergeLines, priceCart } from "../../src/domain/pricing.ts";

describe("money", () => {
  it.each([
    ["20", 2000],
    ["20.00", 2000],
    ["3.5", 350],
    ["3.05", 305],
    ["0", 0],
    ["0.29", 29],
  ])("parses %s", (text, cents) => expect(parseAmount(text)).toBe(cents));

  it.each(["", "20,50", "20.505", "1e3", "-5", "€20", "20.", ".5", " 20", "1,000.00", "NaN"])(
    "refuses %j",
    (text) => expect(parseAmount(text)).toBeNull(),
  );

  it("formats cents", () => {
    expect([0, 5, 350, 2000].map((c) => formatAmount(c))).toEqual(["€0.00", "€0.05", "€3.50", "€20.00"]);
  });
});

describe("pricing", () => {
  const menu = new Map([
    ["a", { name: "A", priceCents: 1000 }],
    ["b", { name: "B", priceCents: 333 }],
  ]);
  const settings = { deliveryFeeCents: 250 };
  const cart = [
    { menuItemId: "a", quantity: 1 },
    { menuItemId: "b", quantity: 3 },
  ];

  it("adds the fee to delivery only", () => {
    expect(priceCart(cart, menu, "delivery", settings)).toMatchObject({ subtotalCents: 1999, deliveryFeeCents: 250, totalCents: 2249 });
    expect(priceCart(cart, menu, "pickup", settings)).toMatchObject({ subtotalCents: 1999, deliveryFeeCents: 0, totalCents: 1999 });
  });

  it("merges repeated items", () => {
    expect(mergeLines([...cart, { menuItemId: "a", quantity: 2 }])).toEqual([
      { menuItemId: "a", quantity: 3 },
      { menuItemId: "b", quantity: 3 },
    ]);
  });

  it("reports price changes that cancel out in the total", () => {
    const moved = new Map([
      ["a", { name: "A", priceCents: 1003 }],
      ["b", { name: "B", priceCents: 332 }],
    ]);
    const before = priceCart(cart, menu, "pickup", settings);
    const after = priceCart(cart, moved, "pickup", settings);
    expect(after.totalCents).toBe(before.totalCents);
    expect(comparePricing(before, after).map((c) => c.what)).toEqual(["item_price", "item_price"]);
    expect(comparePricing(before, before)).toEqual([]);
  });
});

describe("order lifecycle", () => {
  // Written out by hand, so a change to the table must be made twice on purpose.
  const VALID: Record<string, OrderStatus> = {
    "pending accept": "accepted",
    "pending reject": "rejected",
    "pending cancel": "cancelled",
    "accepted start_preparing": "preparing",
    "accepted cancel": "cancelled",
    "preparing mark_ready": "ready",
    "preparing cancel": "cancelled",
    "ready complete": "completed",
    "ready cancel": "cancelled",
  };
  const pairs = orderStatus.enumValues.flatMap((s) => orderAction.enumValues.map((a) => [s, a] as [OrderStatus, OrderAction]));

  it.each(pairs)("%s + %s", (status, action) => {
    const expected = VALID[`${status} ${action}`] ?? null;
    expect(nextStatus(status, action)).toBe(expected);
    expect(allowedActions(status).includes(action)).toBe(expected !== null);
  });
});
