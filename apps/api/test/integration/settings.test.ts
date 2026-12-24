import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openingWindows, restaurantSettings, settingsChanges } from "../../src/db/schema.ts";
import { ITHAKI, MENU, ORDERS } from "../../src/seed/data.ts";
import { useApp } from "../support/harness.ts";

const t = useApp();

describe("settings updates", () => {
  it("changes only the named settings and records who changed them", async () => {
    const before = (await t.anna.get("/v1/settings")).body;
    const reply = await t.anna.patch("/v1/settings", {
      expectedVersion: before.version,
      changes: { deliveryMinimumCents: 2000, deliveryFeeCents: 350 },
    });

    expect(reply.status).toBe(200);
    const after = (await t.anna.get("/v1/settings")).body;
    expect(after).toEqual({
      ...before,
      deliveryMinimumCents: 2000,
      deliveryFeeCents: 350,
      version: before.version + 1,
      updatedAt: "2026-12-23T18:00:00.000Z",
    });
    expect(await t.db.select().from(settingsChanges)).toMatchObject([
      {
        version: 2,
        actor: "Anna (Ithaki)",
        changes: {
          deliveryMinimumCents: { before: 1500, after: 2000 },
          deliveryFeeCents: { before: 250, after: 350 },
        },
      },
    ]);
  });

  it("merges opening hours by day", async () => {
    const after = await t.setSettings({ weeklyHours: { sunday: null, monday: { opens: "12:00", closes: "15:00" } } });
    expect(after.weeklyHours.sunday).toBeNull();
    expect(after.weeklyHours.monday).toEqual({ opens: "12:00", closes: "15:00" });
    expect(after.weeklyHours.friday).toEqual({ opens: "18:00", closes: "02:00" });
    const days = await t.db.select().from(openingWindows).where(eq(openingWindows.restaurantId, ITHAKI));
    expect(days.map((d) => d.weekday).sort()).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it.each([
    ["one valid and one invalid value", { deliveryFeeCents: 999, preparationMinutes: -5 }],
    ["an unknown timezone", { timezone: "Europe/Atlantis", deliveryFeeCents: 999 }],
    ["an invalid day beside a valid one", { weeklyHours: { monday: { opens: "09:00", closes: "12:00" }, friday: { opens: "1", closes: "2" } } }],
    ["an unknown field", { deliveryFeeCents: 999, deliveryFee: 3 }],
    ["null", { deliveryFeeCents: null }],
    ["nothing at all", {}],
  ])("keeps the previous configuration when given %s", async (_, changes) => {
    const before = await t.snapshot();
    const reply = await t.anna.patch("/v1/settings", { expectedVersion: 1, changes });
    expect(reply.status).toBe(400);
    expect(reply.body.error.code).toBe("invalid_input");
    expect(await t.snapshot()).toEqual(before);
  });

  it("does not raise the version when nothing changes", async () => {
    const before = await t.snapshot();
    const reply = await t.anna.patch("/v1/settings", { expectedVersion: 1, changes: { deliveryFeeCents: 250 } });
    expect(reply.status).toBe(200);
    expect(await t.snapshot()).toEqual(before);
  });

  it("rolls back everything when a write fails halfway", async () => {
    // The change record is written last. Making it collide fails the transaction there.
    await t.db.insert(settingsChanges).values({
      restaurantId: ITHAKI, version: 2, actor: "collision", changes: {}, createdAt: new Date(),
    });
    const before = await t.snapshot();
    const reply = await t.anna.patch("/v1/settings", {
      expectedVersion: 1,
      changes: { deliveryFeeCents: 999, weeklyHours: { sunday: null } },
    });
    expect(reply.status).toBe(500);
    expect(reply.body.error.code).toBe("internal_error");
    expect(await t.snapshot()).toEqual(before);
  });
});

describe("requests", () => {
  it.each([
    ["no token", null],
    ["an unknown token", "nope"],
  ])("refuses %s", async (_, token) => {
    const reply = await t.client(token).get("/v1/settings");
    expect(reply.status).toBe(401);
    expect(reply.body.error.code).toBe("unauthorized");
  });

  it("answers malformed input with 400, never a database error", async () => {
    expect((await t.anna.get("/v1/orders/not-a-uuid")).status).toBe(400);
    expect((await t.anna.post("/v1/quotes", "{broken")).status).toBe(400);
    expect((await t.anna.get("/v1/orders?status=eaten")).status).toBe(400);
    expect((await t.anna.patch("/v1/settings", { changes: { deliveryFeeCents: 1 } })).status).toBe(400);
    expect((await t.anna.get("/v1/nowhere")).status).toBe(404);
  });

  it("refuses text the database cannot store", async () => {
    const before = await t.snapshot();
    const nul = "a\0b";
    const replies = [
      await t.anna.post("/v1/customers", { name: nul }),
      await t.anna.post("/v1/menu-items", { name: "Soup", priceCents: 500, description: nul }),
      await t.anna.post(`/v1/orders/${ORDERS.mariaPending}/actions`, { action: "cancel", expectedVersion: 1, reason: nul }),
    ];
    expect(replies.map((r) => r.status)).toEqual([400, 400, 400]);
    expect(await t.snapshot()).toEqual(before);
  });

  it("refuses a menu change that names nothing to change", async () => {
    const before = await t.snapshot();
    expect((await t.anna.patch(`/v1/menu-items/${MENU.moussaka}`, { expectedVersion: 1 })).status).toBe(400);
    expect(await t.snapshot()).toEqual(before);
  });

  it("stores exactly the ten settings", async () => {
    const [row] = await t.db.select().from(restaurantSettings).limit(1);
    const { restaurantId, version, updatedAt, ...columns } = row!;
    expect(Object.keys(columns)).toHaveLength(9); // weekly hours have their own table
  });
});
