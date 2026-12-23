import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { menuItems, orderEvents, orderItems, orders, quotes } from "../../src/db/schema.ts";
import { diagnoseOrdering } from "../../src/domain/diagnosis.ts";
import { CUSTOMERS, MENU, ORDERS } from "../../src/seed/data.ts";
import { useApp, type Client } from "../support/harness.ts";

const t = useApp();
const SEEDED_ORDERS = Object.keys(ORDERS).length;

const cart = (items: [string, number][] = [[MENU.moussaka, 2]], fulfillmentType = "delivery") => ({
  customerId: CUSTOMERS.maria,
  fulfillmentType,
  items: items.map(([menuItemId, quantity]) => ({ menuItemId, quantity })),
});
const quote = async (...args: Parameters<typeof cart>) => {
  const reply = await t.anna.post("/v1/quotes", cart(...args));
  expect(reply.status, JSON.stringify(reply.body)).toBe(201);
  return reply.body;
};
const submit = (quoteId: string, key = "key-1", note = "", as: Client = t.anna) =>
  as.post("/v1/orders", { quoteId, note }, { "idempotency-key": key });
const editItem = async (id: string, change: object) => {
  const [item] = await t.db.select().from(menuItems).where(eq(menuItems.id, id));
  const reply = await t.anna.patch(`/v1/menu-items/${id}`, { expectedVersion: item!.version, ...change });
  expect(reply.status).toBe(200);
};
const countOrders = async () => (await t.db.select().from(orders)).length - SEEDED_ORDERS;
const codes = (reply: { body: any }) => reply.body.error.details.blockers.map((b: any) => b.code);

/** Each way an order can be blocked: how to cause it, and the cart that meets it. */
const BLOCKERS: [string, () => Promise<unknown>, string, Parameters<typeof cart>][] = [
  ["ordering disabled", () => t.setSettings({ acceptingOrders: false }), "ordering_disabled", []],
  ["pickup disabled", () => t.setSettings({ pickupEnabled: false }), "pickup_disabled", [[[MENU.moussaka, 2]], "pickup"]],
  ["delivery disabled", () => t.setSettings({ deliveryEnabled: false }), "delivery_disabled", []],
  ["closed", async () => t.setNow("2026-12-23T10:00:00Z"), "outside_opening_hours", []],
  ["item unavailable", () => editItem(MENU.moussaka, { available: false }), "item_unavailable", []],
  ["delivery minimum raised", () => t.setSettings({ deliveryMinimumCents: 2501 }), "below_minimum", []],
  ["pickup minimum raised", () => t.setSettings({ pickupMinimumCents: 2501 }), "below_minimum", [[[MENU.moussaka, 2]], "pickup"]],
];

describe("quotes and eligibility", () => {
  it("prices on the server", async () => {
    const q = await quote([[MENU.moussaka, 2], [MENU.baklava, 1]]);
    expect(q).toMatchObject({ subtotalCents: 2980, deliveryFeeCents: 250, totalCents: 3230 });
    expect(await quote([[MENU.moussaka, 2]], "pickup")).toMatchObject({ deliveryFeeCents: 0, totalCents: 2500 });
  });

  it.each(BLOCKERS)("refuses a quote when %s, and the diagnosis agrees", async (_, block, code, args) => {
    await block();
    const reply = await t.anna.post("/v1/quotes", cart(...args));
    expect(reply.status).toBe(422);
    expect(codes(reply)).toEqual([code]);

    const { items, fulfillmentType } = cart(...args);
    const diagnosis = await diagnoseOrdering(t.context(), fulfillmentType as "pickup" | "delivery", items);
    expect(diagnosis.blockers.map((b) => b.code)).toEqual([code]);
  });

  it.each(BLOCKERS)("refuses submission when, after the quote, %s", async (_, block, code, args) => {
    const q = await quote(...args);
    await block();
    const reply = await submit(q.id);
    expect(reply.status).toBe(422);
    expect(codes(reply)).toEqual([code]);
    expect(await countOrders()).toBe(0);
  });

  it("reports every blocker at once", async () => {
    await t.setSettings({ acceptingOrders: false, deliveryEnabled: false });
    t.setNow("2026-12-23T10:00:00Z");
    const reply = await t.anna.post("/v1/quotes", cart([[MENU.octopus, 1], [MENU.greekSalad, 1]]));
    expect(codes(reply)).toEqual(["ordering_disabled", "delivery_disabled", "outside_opening_hours", "item_unavailable"]);
  });

  it("keeps pickup and delivery independent", async () => {
    await t.setSettings({ deliveryEnabled: false });
    await quote([[MENU.moussaka, 2]], "pickup");
    await t.setSettings({ deliveryEnabled: true, pickupEnabled: false });
    await quote([[MENU.moussaka, 2]], "delivery");
  });

  it("allows a subtotal exactly at the minimum and ignores the fee", async () => {
    await t.setSettings({ deliveryMinimumCents: 2500 });
    await quote([[MENU.moussaka, 2]]);
    await t.setSettings({ deliveryMinimumCents: 2501 });
    expect((await t.anna.post("/v1/quotes", cart())).status).toBe(422);
  });

  it("tests opening hours at now plus preparation time", async () => {
    // Athens is UTC+2. The window is 18:00 to 02:00 and preparation takes 30 minutes.
    const at = async (iso: string) => {
      t.setNow(iso);
      return (await t.anna.post("/v1/quotes", cart())).status;
    };
    expect(await at("2026-12-23T15:29:59Z")).toBe(422); // ready 17:59
    expect(await at("2026-12-23T15:30:00Z")).toBe(201); // ready 18:00, ordered while closed
    expect(await at("2026-12-23T23:29:00Z")).toBe(201); // ready 01:59 on Thursday
    expect(await at("2026-12-23T23:30:00Z")).toBe(422); // ready 02:00, ordered while open
    expect(await at("2026-12-27T23:00:00Z")).toBe(201); // ready Monday 01:30, Sunday's window
    expect(await at("2026-12-28T18:00:00Z")).toBe(422); // Monday is closed
  });

  it("applies timezone and preparation time changes", async () => {
    t.setNow("2026-12-23T15:20:00Z"); // 17:20 in Athens
    expect((await t.anna.post("/v1/quotes", cart())).status).toBe(422);
    await t.setSettings({ preparationMinutes: 40 });
    await quote();
    await t.setSettings({ preparationMinutes: 0, timezone: "Asia/Dubai" }); // 19:20 there
    await quote();
  });

  it.each([
    ["zero", 0], ["negative", -1], ["fractional", 1.5], ["text", "2"], ["above 99", 100], ["null", null],
  ])("refuses a %s quantity", async (_, quantity) => {
    const reply = await t.anna.post("/v1/quotes", { ...cart(), items: [{ menuItemId: MENU.moussaka, quantity }] });
    expect(reply.status).toBe(400);
    expect(await t.db.select().from(quotes)).toHaveLength(SEEDED_ORDERS);
  });

  it("merges repeated items and applies the quantity limit to the sum", async () => {
    const q = await quote([[MENU.moussaka, 1], [MENU.baklava, 1], [MENU.moussaka, 2]]);
    expect(q.items.map((i: any) => [i.name, i.quantity])).toEqual([["Moussaka", 3], ["Baklava", 1]]);
    expect((await t.anna.post("/v1/quotes", cart([[MENU.moussaka, 60], [MENU.moussaka, 60]]))).status).toBe(400);
  });

  it("refuses empty carts, unknown references and prices sent by the client", async () => {
    const unknown = "00000000-0000-4000-8000-999999999999";
    expect((await t.anna.post("/v1/quotes", cart([]))).status).toBe(400);
    expect((await t.anna.post("/v1/quotes", cart([[unknown, 1]]))).status).toBe(404);
    expect((await t.anna.post("/v1/quotes", { ...cart(), customerId: unknown })).status).toBe(404);
    expect((await t.anna.post("/v1/quotes", { ...cart(), totalCents: 1 })).status).toBe(400);
    const items = [{ menuItemId: MENU.moussaka, quantity: 2, unitPriceCents: 1 }];
    expect((await t.anna.post("/v1/quotes", { ...cart(), items })).status).toBe(400);
  });
});

describe("submission", () => {
  it("creates one order with a snapshot and its first history entry", async () => {
    const q = await quote();
    const { status, body } = await submit(q.id, "key-1", "Third floor");
    expect(status).toBe(201);
    expect(body).toMatchObject({
      status: "pending",
      version: 1,
      note: "Third floor",
      subtotalCents: 2500,
      deliveryFeeCents: 250,
      totalCents: 2750,
      estimatedReadyAt: "2026-12-23T18:30:00.000Z",
      allowedActions: ["accept", "reject", "cancel"],
      items: [{ name: "Moussaka", unitPriceCents: 1250, quantity: 2, lineTotalCents: 2500 }],
      history: [{ version: 1, type: "created", fromStatus: null, toStatus: "pending", actor: "Anna (Ithaki)" }],
    });
  });

  it("starts accepted when auto-accept is on, without touching existing orders", async () => {
    const first = (await submit((await quote()).id, "a")).body;
    await t.setSettings({ autoAccept: true });
    const second = (await submit((await quote()).id, "b")).body;
    expect(second).toMatchObject({ status: "accepted", history: [{ type: "created", toStatus: "accepted" }] });
    expect((await t.anna.get(`/v1/orders/${first.id}`)).body.status).toBe("pending");
  });

  it.each([
    ["an item price", () => editItem(MENU.moussaka, { priceCents: 1300 }), 2850],
    ["the delivery fee", () => t.setSettings({ deliveryFeeCents: 100 }), 2600],
  ])("requires review when %s changed, then accepts the new quote", async (_, change, newTotal) => {
    const q = await quote();
    await change();
    const reply = await submit(q.id);
    expect(reply.status).toBe(409);
    expect(reply.body.error.code).toBe("quote_changed");
    const { quoted, current } = reply.body.error.details;
    expect([quoted.totalCents, current.totalCents]).toEqual([2750, newTotal]);
    expect(await countOrders()).toBe(0);

    const accepted = await submit(current.id);
    expect(accepted.status).toBe(201);
    expect(accepted.body.totalCents).toBe(newTotal);
  });

  it("requires review when prices moved but the total did not", async () => {
    const q = await quote([[MENU.moussaka, 1], [MENU.souvlaki, 1]]);
    await editItem(MENU.moussaka, { priceCents: 1260 });
    await editItem(MENU.souvlaki, { priceCents: 970 });
    const reply = await submit(q.id);
    expect(reply.body.error.code).toBe("quote_changed");
    expect(reply.body.error.details.changes).toHaveLength(2);
  });

  it("does not ask for review when a delivery fee change cannot affect a pickup order", async () => {
    const q = await quote([[MENU.moussaka, 2]], "pickup");
    await t.setSettings({ deliveryFeeCents: 999 });
    expect((await submit(q.id)).status).toBe(201);
  });

  it("keeps the snapshot when the menu changes later", async () => {
    const order = (await submit((await quote()).id)).body;
    await editItem(MENU.moussaka, { name: "Moussaka deluxe", priceCents: 9900, available: false });
    await t.setSettings({ deliveryFeeCents: 0 });
    expect((await t.anna.get(`/v1/orders/${order.id}`)).body).toEqual(order);
  });
});

describe("retries", () => {
  it("returns the same order for a retry, even after closing", async () => {
    const q = await quote();
    const first = await submit(q.id);
    t.setNow("2026-12-24T10:00:00Z");
    await t.setSettings({ acceptingOrders: false });
    const retry = await submit(q.id);
    expect(retry.status).toBe(200);
    expect(retry.body).toEqual(first.body);
    expect(await countOrders()).toBe(1);
  });

  it("creates one order from ten simultaneous retries", async () => {
    const q = await quote();
    const replies = await Promise.all(Array.from({ length: 10 }, () => submit(q.id)));
    expect(replies.map((r) => r.status).sort()).toEqual([...Array(9).fill(200), 201]);
    const id = replies[0]!.body.id;
    expect(new Set(replies.map((r) => r.body.id))).toEqual(new Set([id]));
    expect(await countOrders()).toBe(1);
    expect(await t.db.select().from(orderEvents).where(eq(orderEvents.orderId, id))).toHaveLength(1);
    expect(await t.db.select().from(orderItems).where(eq(orderItems.orderId, id))).toHaveLength(1);
  });

  it("refuses a reused key with different input and keeps the first order", async () => {
    const [a, b] = [await quote(), await quote([[MENU.souvlaki, 3]])];
    const first = (await submit(a.id)).body;
    for (const reply of [await submit(b.id), await submit(a.id, "key-1", "changed note")]) {
      expect(reply.status).toBe(409);
      expect(reply.body.error).toMatchObject({ code: "idempotency_conflict", details: { orderId: first.id } });
    }
    expect((await t.anna.get(`/v1/orders/${first.id}`)).body).toEqual(first);
    expect(await countOrders()).toBe(1);
  });

  it("lets one of several different quotes win a simultaneous key", async () => {
    const quotesToRace = await Promise.all(Array.from({ length: 6 }, () => quote()));
    const replies = await Promise.all(quotesToRace.map((q) => submit(q.id)));
    expect(replies.filter((r) => r.status === 201)).toHaveLength(1);
    expect(replies.filter((r) => r.body.error?.code === "idempotency_conflict")).toHaveLength(5);
    expect(await countOrders()).toBe(1);
  });

  it("turns a quote into one order, whatever the key", async () => {
    const q = await quote();
    const replies = await Promise.all(["a", "b", "c", "d"].map((key) => submit(q.id, key)));
    expect(replies.filter((r) => r.status === 201)).toHaveLength(1);
    expect(replies.filter((r) => r.body.error?.code === "quote_already_used")).toHaveLength(3);
    expect(await countOrders()).toBe(1);
  });

  it("frees the key when an attempt was refused", async () => {
    const q = await quote();
    await t.setSettings({ acceptingOrders: false });
    expect((await submit(q.id)).status).toBe(422);
    await t.setSettings({ acceptingOrders: true });
    expect((await submit(q.id)).status).toBe(201);
  });

  it("needs a key", async () => {
    const q = await quote();
    expect((await t.anna.post("/v1/orders", { quoteId: q.id })).status).toBe(400);
  });
});

describe("lifecycle actions", () => {
  const act = (id: string, action: string, expectedVersion: number, reason?: string) =>
    t.anna.post(`/v1/orders/${id}/actions`, { action, expectedVersion, ...(reason ? { reason } : {}) });

  it("runs the whole path while ordering is off and the restaurant is closed", async () => {
    await t.setSettings({ acceptingOrders: false });
    t.setNow("2026-12-23T10:00:00Z");
    let version = 1;
    for (const [action, status] of [
      ["accept", "accepted"], ["start_preparing", "preparing"], ["mark_ready", "ready"], ["complete", "completed"],
    ] as const) {
      const reply = await act(ORDERS.mariaPending, action, version++);
      expect(reply).toMatchObject({ status: 200, body: { status, version } });
    }
    const { body } = await t.anna.get(`/v1/orders/${ORDERS.mariaPending}`);
    expect(body.history.map((e: any) => [e.fromStatus, e.toStatus])).toEqual([
      [null, "pending"], ["pending", "accepted"], ["accepted", "preparing"], ["preparing", "ready"], ["ready", "completed"],
    ]);
    expect(body.allowedActions).toEqual([]);
  });

  it("refuses invalid actions and leaves no trace", async () => {
    const before = await t.snapshot();
    const reply = await act(ORDERS.eleniCompleted, "cancel", 5);
    expect(reply.status).toBe(409);
    expect(reply.body.error).toMatchObject({ code: "invalid_transition", details: { status: "completed", allowedActions: [] } });
    expect((await act(ORDERS.mariaPending, "complete", 1)).body.error.code).toBe("invalid_transition");
    expect(await t.snapshot()).toEqual(before);
  });

  it("does not let a client set a status", async () => {
    const before = await t.snapshot();
    expect((await act(ORDERS.mariaPending, "completed", 1)).status).toBe(400);
    const reply = await t.anna.post(`/v1/orders/${ORDERS.mariaPending}/actions`, { action: "accept", expectedVersion: 1, status: "completed" });
    expect(reply.status).toBe(400);
    expect(await t.snapshot()).toEqual(before);
  });

  it("records the reason", async () => {
    const { body } = await act(ORDERS.mariaPending, "reject", 1, "Kitchen is full");
    expect(body.history.at(-1)).toMatchObject({ type: "reject", reason: "Kitchen is full" });
  });
});
