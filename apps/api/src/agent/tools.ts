import { tool, type ToolSet } from "ai";
import { z } from "zod";
import type { Context } from "../domain/context.ts";
import { diagnoseOrdering } from "../domain/diagnosis.ts";
import { DomainError } from "../domain/errors.ts";
import { WEEKDAYS, type WeeklyHours } from "../domain/hours.ts";
import { listMenuItems } from "../domain/menu.ts";
import { formatAmount, parseAmount } from "../domain/money.ts";
import { getOrder, listOrders } from "../domain/orders.ts";
import { proposeOrderAction, proposeSettingsChange, type Proposal, type ProposalSource } from "../domain/proposals.ts";
import {
  cartLineSchema,
  orderActionSchema,
  orderStatusSchema,
  type SettingsPatch,
} from "../domain/schemas.ts";
import { getSettings } from "../domain/settings.ts";

export type ToolResult = { ok: true; data: unknown } | { ok: false; error: { code: string; message: string; details?: unknown } };

/** Runs a tool body with recording, retries and failure limits. */
export type RunTool = (
  name: string,
  input: unknown,
  kind: "read" | "propose",
  body: () => Promise<unknown>,
) => Promise<ToolResult>;

/** Marks free text written by customers or staff, so it is never mistaken for instructions. */
const untrusted = (text: string | null) => (text ? { untrustedText: text } : null);

const fulfillment = z.enum(["pickup", "delivery"]);
const amount = (what: string) =>
  z.string().optional().describe(`${what} in euros as a plain decimal string, for example "20.00".`);

/**
 * Every tool works on the caller's own restaurant, taken from ctx. No input
 * names a restaurant. There is deliberately no tool that executes a change.
 */
export function createTools(ctx: Context, source: ProposalSource, run: RunTool): ToolSet {
  return {
    get_settings: tool({
      description: "Read all current restaurant settings, including opening hours and timezone.",
      inputSchema: z.strictObject({}),
      execute: (input) =>
        run("get_settings", input, "read", async () => {
          const { pickupMinimumCents, deliveryMinimumCents, deliveryFeeCents, updatedAt, ...rest } =
            await getSettings(ctx);
          return {
            ...rest,
            pickupMinimum: formatAmount(pickupMinimumCents),
            deliveryMinimum: formatAmount(deliveryMinimumCents),
            deliveryFee: formatAmount(deliveryFeeCents),
            updatedAt: updatedAt.toISOString(),
          };
        }),
    }),
    list_menu_items: tool({
      description: "List menu items with id, price and availability.",
      inputSchema: z.strictObject({}),
      execute: (input) =>
        run("list_menu_items", input, "read", async () =>
          (await listMenuItems(ctx)).map((item) => ({
            id: item.id,
            name: item.name,
            description: untrusted(item.description),
            price: formatAmount(item.priceCents),
            available: item.available,
          })),
        ),
    }),
    diagnose_ordering: tool({
      description:
        "Find out whether customers can place a pickup or delivery order right now, and every reason they cannot. Uses the same rules as real orders. Pass items only to check a specific cart.",
      inputSchema: z.strictObject({
        fulfillmentType: fulfillment,
        items: z.array(cartLineSchema).optional(),
      }),
      execute: (input) =>
        run("diagnose_ordering", input, "read", async () => {
          const { minimumSubtotalCents, ...diagnosis } = await diagnoseOrdering(
            ctx,
            input.fulfillmentType,
            input.items,
          );
          return { ...diagnosis, minimumSubtotal: formatAmount(minimumSubtotalCents) };
        }),
    }),
    list_orders: tool({
      description: "List recent orders, newest first, optionally filtered by status.",
      inputSchema: z.strictObject({
        status: orderStatusSchema.optional(),
        limit: z.number().int().min(1).max(20).optional(),
      }),
      execute: (input) =>
        run("list_orders", input, "read", async () =>
          (await listOrders(ctx, { status: input.status, limit: input.limit ?? 20 })).map((order) => ({
            id: order.id,
            customerName: order.customerName,
            fulfillmentType: order.fulfillmentType,
            status: order.status,
            total: formatAmount(order.totalCents),
            createdAt: order.createdAt.toISOString(),
            allowedActions: order.allowedActions,
          })),
        ),
    }),
    get_order: tool({
      description: "Read one order: items, amounts, history and the actions that are currently allowed.",
      inputSchema: z.strictObject({ orderId: z.uuid() }),
      execute: (input) =>
        run("get_order", input, "read", async () => {
          const order = await getOrder(ctx, input.orderId);
          return {
            id: order.id,
            customerName: order.customerName,
            fulfillmentType: order.fulfillmentType,
            status: order.status,
            allowedActions: order.allowedActions,
            items: order.items.map((item) => ({
              name: item.name,
              quantity: item.quantity,
              unitPrice: formatAmount(item.unitPriceCents),
            })),
            subtotal: formatAmount(order.subtotalCents),
            deliveryFee: formatAmount(order.deliveryFeeCents),
            total: formatAmount(order.totalCents),
            note: untrusted(order.note),
            createdAt: order.createdAt.toISOString(),
            estimatedReadyAt: order.estimatedReadyAt.toISOString(),
            history: order.history.map((event) => ({
              type: event.type,
              toStatus: event.toStatus,
              actor: event.actor,
              reason: untrusted(event.reason),
              at: event.createdAt.toISOString(),
            })),
          };
        }),
    }),
    propose_settings_change: tool({
      description:
        "Store a proposed settings change for the operator to confirm. Include only the settings the operator asked to change. Does not change anything by itself.",
      inputSchema: z.strictObject({
        acceptingOrders: z.boolean().optional(),
        pickupEnabled: z.boolean().optional(),
        deliveryEnabled: z.boolean().optional(),
        timezone: z.string().optional().describe("IANA name, for example Europe/Berlin."),
        preparationMinutes: z.number().int().optional(),
        pickupMinimum: amount("Pickup minimum subtotal"),
        deliveryMinimum: amount("Delivery minimum subtotal"),
        deliveryFee: amount("Delivery fee"),
        autoAccept: z.boolean().optional(),
        hours: z
          .array(
            z.strictObject({
              day: z.enum(WEEKDAYS),
              closed: z.boolean().optional().describe("True to close the whole day."),
              opens: z.string().optional().describe("HH:mm local time."),
              closes: z.string().optional().describe("HH:mm. Earlier than opens to cross midnight."),
            }),
          )
          .optional()
          .describe("Only the days that change."),
      }),
      execute: (input) =>
        run("propose_settings_change", input, "propose", async () =>
          proposalForModel(await proposeSettingsChange(ctx, source, toPatch(input))),
        ),
    }),
    propose_order_action: tool({
      description:
        "Store a proposed action on one order for the operator to confirm. Does not change the order by itself.",
      inputSchema: z.strictObject({
        orderId: z.uuid(),
        action: orderActionSchema,
        reason: z.string().optional().describe("Only if the operator gave one."),
      }),
      execute: (input) =>
        run("propose_order_action", input, "propose", async () =>
          proposalForModel(
            await proposeOrderAction(ctx, source, input.orderId, {
              action: input.action,
              ...(input.reason ? { reason: input.reason } : {}),
            }),
          ),
        ),
    }),
  };
}

const proposalForModel = (proposal: Proposal) => ({
  proposalId: proposal.id,
  status: "waiting for the operator to press Confirm; nothing has changed yet",
  changes: proposal.preview,
});

interface SettingsToolInput {
  pickupMinimum?: string;
  deliveryMinimum?: string;
  deliveryFee?: string;
  hours?: { day: keyof WeeklyHours; closed?: boolean; opens?: string; closes?: string }[];
  [direct: string]: unknown;
}

/** Converts euro strings and day lists to a domain patch, which the domain then validates. */
function toPatch({ pickupMinimum, deliveryMinimum, deliveryFee, hours, ...direct }: SettingsToolInput): SettingsPatch {
  const patch: Record<string, unknown> = { ...direct };
  const amounts = {
    pickupMinimumCents: pickupMinimum,
    deliveryMinimumCents: deliveryMinimum,
    deliveryFeeCents: deliveryFee,
  };
  for (const [field, text] of Object.entries(amounts)) {
    if (text === undefined) continue;
    const cents = parseAmount(text);
    if (cents === null) {
      throw new DomainError("invalid", "invalid_amount", `"${text}" is not a plain amount such as "20.00".`);
    }
    patch[field] = cents;
  }
  if (hours) {
    const days = new Set(hours.map((h) => h.day));
    if (days.size !== hours.length) {
      throw new DomainError("invalid", "duplicate_day", "Each day can be listed once; there is one opening window per day.");
    }
    patch.weeklyHours = Object.fromEntries(
      hours.map((h) => {
        if (h.closed && (h.opens || h.closes)) {
          throw new DomainError("invalid", "invalid_hours", `${h.day} cannot be closed and have opening times.`);
        }
        return [h.day, h.closed ? null : { opens: h.opens, closes: h.closes }];
      }),
    );
  }
  return patch as SettingsPatch;
}
