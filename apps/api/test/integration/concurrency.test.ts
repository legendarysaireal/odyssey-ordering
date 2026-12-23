import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { orderEvents, orders, restaurantSettings, settingsChanges } from "../../src/db/schema.ts";
import type { Context } from "../../src/domain/context.ts";
import { loadSettings, updateSettings } from "../../src/domain/settings.ts";
import { updateMenuItem } from "../../src/domain/menu.ts";
import { CUSTOMERS, ITHAKI, MENU, ORDERS } from "../../src/seed/data.ts";
import { useApp } from "../support/harness.ts";

/** The advanced challenge: two operators change the same observed state. */
const t = useApp();

describe("settings changed by two operators", () => {
  const fee = (cents: number, expectedVersion = 1) => ({ expectedVersion, changes: { deliveryFeeCents: cents } });

  it("refuses the second writer and tells them what changed and who did it", async () => {
    expect((await t.anna.patch("/v1/settings", fee(300))).status).toBe(200);
    const reply = await t.nikos.patch("/v1/settings", fee(400));

    expect(reply.status).toBe(409);
    expect(reply.body.error).toMatchObject({
      code: "version_conflict",
      details: {
        expectedVersion: 1,
        currentVersion: 2,
        current: { deliveryFeeCents: 300, version: 2 },
        changesSince: [{ version: 2, actor: "Anna (Ithaki)", changes: { deliveryFeeCents: { before: 250, after: 300 } } }],
      },
    });
    // The response is enough to review and try again.
    const retry = await t.nikos.patch("/v1/settings", fee(400, reply.body.error.details.currentVersion));
    expect(retry.body).toMatchObject({ deliveryFeeCents: 400, version: 3 });
  });

  it("also conflicts when they edit different settings", async () => {
    await t.anna.patch("/v1/settings", fee(300));
    const reply = await t.nikos.patch("/v1/settings", { expectedVersion: 1, changes: { preparationMinutes: 45 } });
    expect(reply.status).toBe(409);
    const { body } = await t.anna.get("/v1/settings");
    expect(body).toMatchObject({ deliveryFeeCents: 300, preparationMinutes: 30 });
  });

  it("lets exactly one of many simultaneous writers through", async () => {
    const replies = await t.race(
      (holder) => loadSettings(holder.db, ITHAKI, "update"),
      12,
      () => Promise.all(Array.from({ length: 12 }, (_, i) => (i % 2 ? t.anna : t.nikos).patch("/v1/settings", fee(1000 + i)))),
    );
    const winners = replies.filter((r) => r.status === 200);
    expect(winners).toHaveLength(1);
    expect(replies.filter((r) => r.body.error?.code === "version_conflict")).toHaveLength(11);

    const [row] = await t.db.select().from(restaurantSettings).where(eq(restaurantSettings.restaurantId, ITHAKI));
    expect(row).toMatchObject({ version: 2, deliveryFeeCents: winners[0]!.body.deliveryFeeCents });
    expect(await t.db.select().from(settingsChanges)).toHaveLength(1);
  });
});

describe("an order handled by two operators", () => {
  it("applies one of two simultaneous actions", async () => {
    const path = `/v1/orders/${ORDERS.mariaPending}/actions`;
    const replies = await Promise.all([
      t.anna.post(path, { action: "accept", expectedVersion: 1 }),
      t.nikos.post(path, { action: "reject", expectedVersion: 1 }),
    ]);
    expect(replies.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = replies.find((r) => r.status === 200)!;
    const loser = replies.find((r) => r.status === 409)!;
    expect(loser.body.error).toMatchObject({
      code: "version_conflict",
      details: { currentVersion: 2, current: { status: winner.body.status }, changesSince: [{ version: 2 }] },
    });
    const [row] = await t.db.select().from(orders).where(eq(orders.id, ORDERS.mariaPending));
    expect(row).toMatchObject({ status: winner.body.status, version: 2 });
    const events = await t.db.select().from(orderEvents).where(eq(orderEvents.orderId, ORDERS.mariaPending));
    expect(events).toHaveLength(2);
  });

  it("refuses an action based on an old view even if it would still be valid", async () => {
    const path = `/v1/orders/${ORDERS.mariaPending}/actions`;
    await t.anna.post(path, { action: "accept", expectedVersion: 1 });
    // Cancelling an accepted order is allowed, but Nikos thinks it is still pending.
    const reply = await t.nikos.post(path, { action: "cancel", expectedVersion: 1 });
    expect(reply.body.error).toMatchObject({ code: "version_conflict", details: { current: { status: "accepted" } } });
  });
});

describe("an order submitted while prices are changing", () => {
  // The change has been written but not committed when the submission arrives.
  // The submission must wait for it, not slip through at the old price.
  it.each([
    ["delivery fee", (ctx: Context) => updateSettings(ctx, { patch: { deliveryFeeCents: 999 }, expectedVersion: 1 })],
    ["item price", (ctx: Context) => updateMenuItem(ctx, MENU.moussaka, { priceCents: 1999, expectedVersion: 1 })],
  ])("waits for the new %s and asks for review", async (_, change) => {
    const quote = (
      await t.anna.post("/v1/quotes", {
        customerId: CUSTOMERS.maria,
        fulfillmentType: "delivery",
        items: [{ menuItemId: MENU.moussaka, quantity: 2 }],
      })
    ).body;
    const reply = await t.race(change, 1, () =>
      t.anna.post("/v1/orders", { quoteId: quote.id }, { "idempotency-key": "race" }),
    );
    expect(reply.status).toBe(409);
    expect(reply.body.error.code).toBe("quote_changed");
  });
});

describe("menu items changed by two operators", () => {
  it("refuses the second writer", async () => {
    const path = `/v1/menu-items/${MENU.moussaka}`;
    expect((await t.anna.patch(path, { expectedVersion: 1, priceCents: 1300 })).status).toBe(200);
    const reply = await t.nikos.patch(path, { expectedVersion: 1, available: false });
    expect(reply.body.error).toMatchObject({ code: "version_conflict", details: { current: { priceCents: 1300, available: true } } });
  });
});
