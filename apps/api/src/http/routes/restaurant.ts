import { createRoute, z } from "@hono/zod-openapi";
import { eq } from "drizzle-orm";
import { restaurants } from "../../db/schema.ts";
import { createCustomer, listCustomers, loadCustomer } from "../../domain/customers.ts";
import { diagnoseOrdering } from "../../domain/diagnosis.ts";
import { createMenuItem, listMenuItems, updateMenuItem } from "../../domain/menu.ts";
import { getSettings, updateSettings } from "../../domain/settings.ts";
import type { App } from "../app.ts";
import { errors, json, jsonBody } from "../openapi.ts";
import * as S from "../schemas.ts";
import { omitTenant, wire } from "../wire.ts";

const id = z.object({ id: z.uuid() });

export function registerRestaurantRoutes(app: App) {
  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/restaurant",
      operationId: "getRestaurant",
      responses: { 200: json(S.Restaurant, "The caller's restaurant and whether it can take orders now"), ...errors() },
    }),
    async (c) => {
      const ctx = c.var.ctx;
      const [restaurant] = await ctx.db.select().from(restaurants).where(eq(restaurants.id, ctx.restaurantId));
      const pickup = await diagnoseOrdering(ctx, "pickup");
      const delivery = await diagnoseOrdering(ctx, "delivery");
      const { id, name, currency } = restaurant!;
      return c.json(
        wire({
          id,
          name,
          currency,
          operator: ctx.actor,
          pickup: { canOrder: pickup.canOrder, blockers: pickup.blockers },
          delivery: { canOrder: delivery.canOrder, blockers: delivery.blockers },
        }),
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/settings",
      operationId: "getSettings",
      responses: { 200: json(S.Settings, "Current settings"), ...errors() },
    }),
    async (c) => c.json(wire(await getSettings(c.var.ctx)), 200),
  );

  app.openapi(
    createRoute({
      method: "patch",
      path: "/v1/settings",
      operationId: "updateSettings",
      description:
        "Changes only the named settings, all or nothing. expectedVersion is the version the change was based on; if the settings have moved on, the 409 response lists what changed and who changed it.",
      request: { body: jsonBody(S.SettingsUpdate) },
      responses: { 200: json(S.Settings, "Updated settings"), ...errors(409) },
    }),
    async (c) => {
      const { expectedVersion, changes } = c.req.valid("json");
      return c.json(wire(await updateSettings(c.var.ctx, { patch: changes, expectedVersion })), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/menu-items",
      operationId: "listMenuItems",
      responses: { 200: json(z.array(S.MenuItem), "The whole menu"), ...errors() },
    }),
    async (c) => c.json(wire((await listMenuItems(c.var.ctx)).map(omitTenant)), 200),
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/menu-items",
      operationId: "createMenuItem",
      request: { body: jsonBody(S.MenuItemCreate) },
      responses: { 201: json(S.MenuItem, "Created item"), ...errors() },
    }),
    async (c) => c.json(wire(omitTenant(await createMenuItem(c.var.ctx, c.req.valid("json")))), 201),
  );

  app.openapi(
    createRoute({
      method: "patch",
      path: "/v1/menu-items/{id}",
      operationId: "updateMenuItem",
      request: { params: id, body: jsonBody(S.MenuItemPatch) },
      responses: { 200: json(S.MenuItem, "Updated item"), ...errors(404, 409) },
    }),
    async (c) =>
      c.json(wire(omitTenant(await updateMenuItem(c.var.ctx, c.req.valid("param").id, c.req.valid("json")))), 200),
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/customers",
      operationId: "listCustomers",
      responses: { 200: json(z.array(S.Customer), "Customers of this restaurant"), ...errors() },
    }),
    async (c) => c.json(wire((await listCustomers(c.var.ctx)).map(omitTenant)), 200),
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/customers",
      operationId: "createCustomer",
      request: { body: jsonBody(S.CustomerCreate) },
      responses: { 201: json(S.Customer, "Created customer"), ...errors() },
    }),
    async (c) => c.json(wire(omitTenant(await createCustomer(c.var.ctx, c.req.valid("json")))), 201),
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/customers/{id}",
      operationId: "getCustomer",
      request: { params: id },
      responses: { 200: json(S.Customer, "One customer"), ...errors(404) },
    }),
    async (c) => {
      const { db, restaurantId } = c.var.ctx;
      return c.json(wire(omitTenant(await loadCustomer(db, restaurantId, c.req.valid("param").id))), 200);
    },
  );
}
