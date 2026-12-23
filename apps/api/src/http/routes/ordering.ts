import { createRoute, z } from "@hono/zod-openapi";
import { applyOrderAction, getOrder, listOrders, submitOrder } from "../../domain/orders.ts";
import { createQuote, loadQuote } from "../../domain/quotes.ts";
import { idempotencyKeySchema, orderStatusSchema } from "../../domain/schemas.ts";
import type { App } from "../app.ts";
import { errors, json, jsonBody } from "../openapi.ts";
import * as S from "../schemas.ts";
import { wire } from "../wire.ts";

const id = z.object({ id: z.uuid() });

export function registerOrderingRoutes(app: App) {
  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/quotes",
      operationId: "createQuote",
      description: "Prices a cart with current rules. Refused with every blocker if it could not be ordered now.",
      request: { body: jsonBody(S.QuoteCreate) },
      responses: { 201: json(S.Quote, "Priced quote"), ...errors(404, 422) },
    }),
    async (c) => c.json(wire(await createQuote(c.var.ctx, c.req.valid("json"))), 201),
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/quotes/{id}",
      operationId: "getQuote",
      request: { params: id },
      responses: { 200: json(S.Quote, "One quote"), ...errors(404) },
    }),
    async (c) => {
      const { db, restaurantId } = c.var.ctx;
      return c.json(wire(await loadQuote(db, restaurantId, c.req.valid("param").id)), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/orders",
      operationId: "submitOrder",
      description:
        "Turns a quote into one order after checking menu, settings and time again. Send the same Idempotency-Key when retrying. If a price changed, the 409 quote_changed response contains a new quote to review and submit.",
      request: {
        headers: z.object({ "idempotency-key": idempotencyKeySchema }),
        body: jsonBody(S.OrderSubmit),
      },
      responses: {
        200: json(S.Order, "A retry: the order created earlier"),
        201: json(S.Order, "Created order"),
        ...errors(404, 409, 422),
      },
    }),
    async (c) => {
      const { order, replayed } = await submitOrder(
        c.var.ctx,
        c.req.valid("json"),
        c.req.valid("header")["idempotency-key"],
      );
      return replayed ? c.json(wire(order), 200) : c.json(wire(order), 201);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/orders",
      operationId: "listOrders",
      request: {
        query: z.object({
          status: orderStatusSchema.optional(),
          limit: z.coerce.number().int().min(1).max(100).default(50),
        }),
      },
      responses: { 200: json(z.array(S.OrderSummary), "Newest first"), ...errors() },
    }),
    async (c) => c.json(wire(await listOrders(c.var.ctx, c.req.valid("query"))), 200),
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/orders/{id}",
      operationId: "getOrder",
      request: { params: id },
      responses: { 200: json(S.Order, "Order with items and history"), ...errors(404) },
    }),
    async (c) => c.json(wire(await getOrder(c.var.ctx, c.req.valid("param").id)), 200),
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/orders/{id}/actions",
      operationId: "applyOrderAction",
      description: "Moves an order along its lifecycle. allowedActions on the order lists what is valid now.",
      request: { params: id, body: jsonBody(S.OrderActionInput) },
      responses: { 200: json(S.Order, "Updated order"), ...errors(404, 409) },
    }),
    async (c) =>
      c.json(wire(await applyOrderAction(c.var.ctx, c.req.valid("param").id, c.req.valid("json"))), 200),
  );
}
