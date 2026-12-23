import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { CUSTOMERS, ITHAKI, MENU, ORDERS } from "../../src/seed/data.ts";
import { useApp } from "../support/harness.ts";

const t = useApp();
const NOWHERE = "00000000-0000-4000-8000-999999999999";

describe("another restaurant's data", () => {
  it("looks exactly like data that does not exist, for reads and writes", async () => {
    const quote = (
      await t.anna.post("/v1/quotes", {
        customerId: CUSTOMERS.maria,
        fulfillmentType: "pickup",
        items: [{ menuItemId: MENU.moussaka, quantity: 2 }],
      })
    ).body;
    const conversation = (await t.anna.post("/v1/assistant/conversations")).body;
    const before = await t.snapshot();

    // Every route that takes an id, called by the other restaurant.
    const attempts: [string, (id: string) => ReturnType<typeof t.petra.get>, string][] = [
      ["read order", (id) => t.petra.get(`/v1/orders/${id}`), ORDERS.mariaPending],
      ["act on order", (id) => t.petra.post(`/v1/orders/${id}/actions`, { action: "cancel", expectedVersion: 1 }), ORDERS.mariaPending],
      ["read quote", (id) => t.petra.get(`/v1/quotes/${id}`), quote.id],
      ["submit quote", (id) => t.petra.post("/v1/orders", { quoteId: id }, { "idempotency-key": "x" }), quote.id],
      ["read customer", (id) => t.petra.get(`/v1/customers/${id}`), CUSTOMERS.maria],
      ["edit menu item", (id) => t.petra.patch(`/v1/menu-items/${id}`, { expectedVersion: 1, priceCents: 1 }), MENU.moussaka],
      ["quote for customer", (id) => t.petra.post("/v1/quotes", { customerId: id, fulfillmentType: "pickup", items: [{ menuItemId: MENU.schnitzel, quantity: 1 }] }), CUSTOMERS.maria],
      ["quote for menu item", (id) => t.petra.post("/v1/quotes", { customerId: CUSTOMERS.jonas, fulfillmentType: "pickup", items: [{ menuItemId: id, quantity: 1 }] }), MENU.moussaka],
      ["read conversation", (id) => t.petra.get(`/v1/assistant/conversations/${id}`), conversation.id],
    ];
    for (const [name, attempt, foreignId] of attempts) {
      const foreign = await attempt(foreignId);
      const missing = await attempt(NOWHERE);
      expect(foreign.status, name).toBe(404);
      expect(foreign, name).toEqual(missing);
    }
    expect(await t.snapshot()).toEqual(before);
  });

  it("never appears in lists", async () => {
    const ithaki = JSON.stringify([
      (await t.anna.get("/v1/orders")).body,
      (await t.anna.get("/v1/menu-items")).body,
      (await t.anna.get("/v1/customers")).body,
    ]);
    const penelope = JSON.stringify([
      (await t.petra.get("/v1/orders")).body,
      (await t.petra.get("/v1/menu-items")).body,
      (await t.petra.get("/v1/customers")).body,
    ]);
    expect(ithaki).toContain("Maria Papadaki");
    expect(ithaki).not.toMatch(/Jonas|Lena|Schnitzel/);
    expect(penelope).toContain("Jonas Weber");
    expect(penelope).not.toMatch(/Maria|Dimitris|Moussaka/);
  });

  it("cannot be reached by naming a restaurant", async () => {
    const before = await t.snapshot();
    const read = await t.petra.get(`/v1/settings?restaurantId=${ITHAKI}`);
    expect(read.body.timezone).toBe("Europe/Berlin");
    const write = await t.petra.patch("/v1/settings", { expectedVersion: 1, restaurantId: ITHAKI, changes: { deliveryFeeCents: 0 } });
    expect(write.status).toBe(400);
    expect(await t.snapshot()).toEqual(before);
  });

  it("keeps idempotency keys apart", async () => {
    const order = async (client: typeof t.anna, customerId: string, menuItemId: string) => {
      const quote = (await client.post("/v1/quotes", { customerId, fulfillmentType: "pickup", items: [{ menuItemId, quantity: 1 }] })).body;
      return client.post("/v1/orders", { quoteId: quote.id }, { "idempotency-key": "same-key" });
    };
    expect((await order(t.anna, CUSTOMERS.maria, MENU.moussaka)).status).toBe(201);
    expect((await order(t.petra, CUSTOMERS.jonas, MENU.schnitzel)).status).toBe(201);
  });

  it("is refused by the database itself", async () => {
    const moveOrder = t.db.execute(sql`update orders set customer_id = ${CUSTOMERS.jonas} where id = ${ORDERS.mariaPending}`);
    await expect(moveOrder).rejects.toMatchObject({ cause: { constraint: "orders_customer_fk" } });
  });
});
