import { createSelectSchema } from "drizzle-zod";
import { z } from "@hono/zod-openapi";
import {
  agentProposals,
  agentRuns,
  agentToolCalls,
  customers,
  menuItems,
  orderEvents,
  orderItems,
  orders,
  quotes,
  restaurants,
} from "../db/schema.ts";
import {
  customerCreateSchema,
  menuItemCreateSchema,
  menuItemPatchSchema,
  orderActionInputSchema,
  orderActionSchema,
  orderSubmitSchema,
  quoteCreateSchema,
  settingsPatchSchema,
  settingsValuesSchema,
  expectedVersionSchema,
} from "../domain/schemas.ts";

/** Wire shapes. They reuse the Drizzle columns; only dates differ, because JSON has no date type. */
const instant = () => z.iso.datetime();
const instantOrNull = () => z.iso.datetime().nullable();

// Domain schemas may be created before this library adds .openapi() to Zod.
// Cloning gives a copy that has it, and keeps the domain free of HTTP imports.

export const ErrorResponse = z
  .object({
    error: z.object({
      code: z.string(),
      message: z.string(),
      details: z.record(z.string(), z.unknown()),
    }),
  })
  .openapi("ErrorResponse");

const Blocker = z.object({ code: z.string(), message: z.string(), details: z.record(z.string(), z.unknown()) }).openapi("Blocker");
const Availability = z.object({ canOrder: z.boolean(), blockers: z.array(Blocker) }).openapi("Availability");

export const Restaurant = createSelectSchema(restaurants)
  .pick({ id: true, name: true, currency: true })
  .extend({ operator: z.string(), pickup: Availability, delivery: Availability })
  .openapi("Restaurant");

export const Settings = settingsValuesSchema
  .extend({ version: expectedVersionSchema, updatedAt: instant() })
  .openapi("Settings");
export const SettingsUpdate = z
  .strictObject({ expectedVersion: expectedVersionSchema, changes: settingsPatchSchema })
  .openapi("SettingsUpdate");

export const MenuItem = createSelectSchema(menuItems, { createdAt: instant, updatedAt: instant })
  .omit({ restaurantId: true })
  .openapi("MenuItem");
export const MenuItemCreate = menuItemCreateSchema.clone().openapi("MenuItemCreate");
export const MenuItemPatch = menuItemPatchSchema.clone().openapi("MenuItemPatch");

export const Customer = createSelectSchema(customers, { createdAt: instant })
  .omit({ restaurantId: true })
  .openapi("Customer");
export const CustomerCreate = customerCreateSchema.clone().openapi("CustomerCreate");

const PricedLine = createSelectSchema(orderItems)
  .pick({ menuItemId: true, name: true, unitPriceCents: true, quantity: true, lineTotalCents: true })
  .openapi("PricedLine");

export const Quote = createSelectSchema(quotes, { createdAt: instant })
  .omit({ restaurantId: true })
  .extend({ items: z.array(PricedLine) })
  .openapi("Quote");
export const QuoteCreate = quoteCreateSchema.clone().openapi("QuoteCreate");

export const OrderSummary = createSelectSchema(orders, {
  createdAt: instant,
  updatedAt: instant,
  estimatedReadyAt: instant,
})
  .omit({ restaurantId: true, idempotencyKey: true, requestHash: true })
  .extend({ customerName: z.string(), allowedActions: z.array(orderActionSchema) })
  .openapi("OrderSummary");
const OrderEvent = createSelectSchema(orderEvents, { createdAt: instant })
  .omit({ restaurantId: true, orderId: true })
  .openapi("OrderEvent");
export const Order = OrderSummary.extend({
  items: z.array(PricedLine),
  history: z.array(OrderEvent),
}).openapi("Order");
export const OrderSubmit = orderSubmitSchema.clone().openapi("OrderSubmit");
export const OrderActionInput = orderActionInputSchema.clone().openapi("OrderActionInput");

const PreviewLine = z.object({ field: z.string(), before: z.string(), after: z.string() });
export const Proposal = createSelectSchema(agentProposals, {
  createdAt: instant,
  expiresAt: instant,
  decidedAt: instantOrNull,
  change: () => z.unknown(),
  preview: () => z.array(PreviewLine),
})
  .omit({ restaurantId: true })
  .openapi("Proposal");

const ToolCall = createSelectSchema(agentToolCalls, {
  startedAt: instant,
  input: () => z.unknown(),
  result: () => z.unknown(),
})
  .omit({ restaurantId: true, runId: true })
  .openapi("ToolCall");
export const Run = createSelectSchema(agentRuns, { startedAt: instant, finishedAt: instantOrNull })
  .omit({ restaurantId: true })
  .extend({ toolCalls: z.array(ToolCall), summary: z.string() })
  .openapi("AgentRun");
export const Conversation = z
  .object({ id: z.uuid(), createdAt: instant(), runs: z.array(Run), proposals: z.array(Proposal) })
  .openapi("Conversation");
export const ChatMessage = z
  .strictObject({ message: z.string().trim().min(1).max(2000) })
  .openapi("ChatMessage");
