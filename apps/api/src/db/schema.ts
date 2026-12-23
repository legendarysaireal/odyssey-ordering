import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * The single source of persisted shapes. API schemas are derived from these
 * tables with drizzle-zod, and the OpenAPI document from those.
 *
 * Tenant-owned tables carry restaurant_id, and foreign keys between them
 * include it, so the database refuses a row that mixes two restaurants.
 */

export const fulfillmentType = pgEnum("fulfillment_type", ["pickup", "delivery"]);
export const orderStatus = pgEnum("order_status", [
  "pending",
  "accepted",
  "preparing",
  "ready",
  "completed",
  "rejected",
  "cancelled",
]);
export const orderAction = pgEnum("order_action", [
  "accept",
  "reject",
  "start_preparing",
  "mark_ready",
  "complete",
  "cancel",
]);
export const orderEventType = pgEnum("order_event_type", ["created", ...orderAction.enumValues]);
export const proposalKind = pgEnum("proposal_kind", ["settings_change", "order_action"]);
export const proposalStatus = pgEnum("proposal_status", [
  "pending",
  "executed",
  "rejected",
  "stale",
  "failed",
  "expired",
  "superseded",
]);
export const runStatus = pgEnum("run_status", ["running", "finished"]);
export const runOutcome = pgEnum("run_outcome", [
  "answered",
  "proposal_pending",
  "tool_failed",
  "limit_reached",
  "model_error",
  "interrupted",
]);

const instant = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export const restaurants = pgTable("restaurants", {
  id: uuid().primaryKey(),
  name: text().notNull(),
  currency: text().notNull().default("EUR"),
  createdAt: instant("created_at").notNull(),
});

export const apiTokens = pgTable("api_tokens", {
  id: uuid().primaryKey(),
  restaurantId: uuid("restaurant_id")
    .notNull()
    .references(() => restaurants.id),
  /** SHA-256 of the bearer token. The token itself is never stored. */
  tokenHash: text("token_hash").notNull().unique(),
  label: text().notNull(),
});

export const restaurantSettings = pgTable(
  "restaurant_settings",
  {
    restaurantId: uuid("restaurant_id")
      .primaryKey()
      .references(() => restaurants.id),
    acceptingOrders: boolean("accepting_orders").notNull(),
    pickupEnabled: boolean("pickup_enabled").notNull(),
    deliveryEnabled: boolean("delivery_enabled").notNull(),
    timezone: text().notNull(),
    preparationMinutes: integer("preparation_minutes").notNull(),
    pickupMinimumCents: integer("pickup_minimum_cents").notNull(),
    deliveryMinimumCents: integer("delivery_minimum_cents").notNull(),
    deliveryFeeCents: integer("delivery_fee_cents").notNull(),
    autoAccept: boolean("auto_accept").notNull(),
    version: integer().notNull().default(1),
    updatedAt: instant("updated_at").notNull(),
  },
  (t) => [
    check("settings_preparation_range", sql`${t.preparationMinutes} between 0 and 1440`),
    check("settings_pickup_minimum_range", sql`${t.pickupMinimumCents} between 0 and 1000000`),
    check("settings_delivery_minimum_range", sql`${t.deliveryMinimumCents} between 0 and 1000000`),
    check("settings_delivery_fee_range", sql`${t.deliveryFeeCents} between 0 and 1000000`),
  ],
);

/** One optional window per ISO weekday (1 = Monday). No row means closed. */
export const openingWindows = pgTable(
  "opening_windows",
  {
    restaurantId: uuid("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    weekday: integer().notNull(),
    opensMinute: integer("opens_minute").notNull(),
    /** Smaller than opensMinute when the window crosses midnight. */
    closesMinute: integer("closes_minute").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.restaurantId, t.weekday] }),
    check("window_weekday_range", sql`${t.weekday} between 1 and 7`),
    check("window_opens_range", sql`${t.opensMinute} between 0 and 1439`),
    check("window_closes_range", sql`${t.closesMinute} between 0 and 1440`),
    check("window_not_empty", sql`${t.opensMinute} <> ${t.closesMinute}`),
  ],
);

export const agentConversations = pgTable(
  "agent_conversations",
  {
    id: uuid().primaryKey(),
    restaurantId: uuid("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    createdBy: text("created_by").notNull(),
    createdAt: instant("created_at").notNull(),
  },
  (t) => [unique("conversations_tenant_id").on(t.restaurantId, t.id)],
);

export const agentRuns = pgTable(
  "agent_runs",
  {
    id: uuid().primaryKey(),
    restaurantId: uuid("restaurant_id").notNull(),
    conversationId: uuid("conversation_id").notNull(),
    sequence: integer().notNull(),
    userMessage: text("user_message").notNull(),
    assistantMessage: text("assistant_message"),
    model: text().notNull(),
    status: runStatus().notNull(),
    outcome: runOutcome(),
    errorDetail: text("error_detail"),
    steps: integer().notNull().default(0),
    startedAt: instant("started_at").notNull(),
    finishedAt: instant("finished_at"),
  },
  (t) => [
    unique("runs_tenant_id").on(t.restaurantId, t.id),
    unique("runs_sequence").on(t.conversationId, t.sequence),
    foreignKey({
      name: "runs_conversation_fk",
      columns: [t.restaurantId, t.conversationId],
      foreignColumns: [agentConversations.restaurantId, agentConversations.id],
    }),
    // At most one turn at a time per conversation.
    uniqueIndex("runs_one_running").on(t.conversationId).where(sql`${t.status} = 'running'`),
  ],
);

export const agentToolCalls = pgTable(
  "agent_tool_calls",
  {
    runId: uuid("run_id").notNull(),
    restaurantId: uuid("restaurant_id").notNull(),
    sequence: integer().notNull(),
    toolName: text("tool_name").notNull(),
    input: jsonb().$type<unknown>().notNull(),
    result: jsonb().$type<unknown>().notNull(),
    ok: boolean().notNull(),
    attempts: integer().notNull().default(1),
    startedAt: instant("started_at").notNull(),
    durationMs: integer("duration_ms").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.runId, t.sequence] }),
    foreignKey({
      name: "tool_calls_run_fk",
      columns: [t.restaurantId, t.runId],
      foreignColumns: [agentRuns.restaurantId, agentRuns.id],
    }),
  ],
);

export const agentProposals = pgTable(
  "agent_proposals",
  {
    id: uuid().primaryKey(),
    restaurantId: uuid("restaurant_id").notNull(),
    conversationId: uuid("conversation_id").notNull(),
    runId: uuid("run_id").notNull(),
    kind: proposalKind().notNull(),
    /** The order for an order_action; null for a settings change. */
    orderId: uuid("order_id"),
    /** Exactly what will be executed. Confirmation cannot alter it. */
    change: jsonb().$type<unknown>().notNull(),
    /** What the operator is shown, computed by the server. */
    preview: jsonb().$type<{ field: string; before: string; after: string }[]>().notNull(),
    observedVersion: integer("observed_version").notNull(),
    status: proposalStatus().notNull(),
    outcomeMessage: text("outcome_message"),
    createdAt: instant("created_at").notNull(),
    expiresAt: instant("expires_at").notNull(),
    decidedAt: instant("decided_at"),
    decidedBy: text("decided_by"),
  },
  (t) => [
    unique("proposals_tenant_id").on(t.restaurantId, t.id),
    foreignKey({
      name: "proposals_run_fk",
      columns: [t.restaurantId, t.runId],
      foreignColumns: [agentRuns.restaurantId, agentRuns.id],
    }),
    foreignKey({
      name: "proposals_conversation_fk",
      columns: [t.restaurantId, t.conversationId],
      foreignColumns: [agentConversations.restaurantId, agentConversations.id],
    }),
    check(
      "proposals_order_target",
      sql`(${t.kind} = 'order_action') = (${t.orderId} is not null)`,
    ),
  ],
);

/** One row per settings version after the first. Makes conflicts explainable. */
export const settingsChanges = pgTable(
  "settings_changes",
  {
    restaurantId: uuid("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    version: integer().notNull(),
    actor: text().notNull(),
    changes: jsonb().$type<Record<string, { before: unknown; after: unknown }>>().notNull(),
    proposalId: uuid("proposal_id"),
    createdAt: instant("created_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.restaurantId, t.version] }),
    foreignKey({
      name: "settings_changes_proposal_fk",
      columns: [t.restaurantId, t.proposalId],
      foreignColumns: [agentProposals.restaurantId, agentProposals.id],
    }),
  ],
);

export const menuItems = pgTable(
  "menu_items",
  {
    id: uuid().primaryKey(),
    restaurantId: uuid("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    name: text().notNull(),
    description: text().notNull().default(""),
    priceCents: integer("price_cents").notNull(),
    available: boolean().notNull().default(true),
    version: integer().notNull().default(1),
    createdAt: instant("created_at").notNull(),
    updatedAt: instant("updated_at").notNull(),
  },
  (t) => [
    unique("menu_items_tenant_id").on(t.restaurantId, t.id),
    // The cap keeps the largest possible order total inside a 32-bit integer.
    check("menu_items_price_range", sql`${t.priceCents} between 0 and 100000`),
  ],
);

export const customers = pgTable(
  "customers",
  {
    id: uuid().primaryKey(),
    restaurantId: uuid("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    name: text().notNull(),
    phone: text(),
    note: text().notNull().default(""),
    createdAt: instant("created_at").notNull(),
  },
  (t) => [unique("customers_tenant_id").on(t.restaurantId, t.id)],
);

export const quotes = pgTable(
  "quotes",
  {
    id: uuid().primaryKey(),
    restaurantId: uuid("restaurant_id").notNull(),
    customerId: uuid("customer_id").notNull(),
    fulfillmentType: fulfillmentType("fulfillment_type").notNull(),
    subtotalCents: integer("subtotal_cents").notNull(),
    deliveryFeeCents: integer("delivery_fee_cents").notNull(),
    totalCents: integer("total_cents").notNull(),
    createdAt: instant("created_at").notNull(),
  },
  (t) => [
    unique("quotes_tenant_id").on(t.restaurantId, t.id),
    foreignKey({
      name: "quotes_customer_fk",
      columns: [t.restaurantId, t.customerId],
      foreignColumns: [customers.restaurantId, customers.id],
    }),
    check("quotes_total_adds_up", sql`${t.totalCents} = ${t.subtotalCents} + ${t.deliveryFeeCents}`),
  ],
);

export const quoteItems = pgTable(
  "quote_items",
  {
    restaurantId: uuid("restaurant_id").notNull(),
    quoteId: uuid("quote_id").notNull(),
    lineNumber: integer("line_number").notNull(),
    menuItemId: uuid("menu_item_id").notNull(),
    name: text().notNull(),
    unitPriceCents: integer("unit_price_cents").notNull(),
    quantity: integer().notNull(),
    lineTotalCents: integer("line_total_cents").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.quoteId, t.lineNumber] }),
    foreignKey({
      name: "quote_items_quote_fk",
      columns: [t.restaurantId, t.quoteId],
      foreignColumns: [quotes.restaurantId, quotes.id],
    }),
    foreignKey({
      name: "quote_items_menu_item_fk",
      columns: [t.restaurantId, t.menuItemId],
      foreignColumns: [menuItems.restaurantId, menuItems.id],
    }),
    check("quote_items_quantity_range", sql`${t.quantity} between 1 and 99`),
    check("quote_items_line_total", sql`${t.lineTotalCents} = ${t.unitPriceCents} * ${t.quantity}`),
  ],
);

export const orders = pgTable(
  "orders",
  {
    id: uuid().primaryKey(),
    restaurantId: uuid("restaurant_id").notNull(),
    customerId: uuid("customer_id").notNull(),
    quoteId: uuid("quote_id").notNull(),
    fulfillmentType: fulfillmentType("fulfillment_type").notNull(),
    status: orderStatus().notNull(),
    subtotalCents: integer("subtotal_cents").notNull(),
    deliveryFeeCents: integer("delivery_fee_cents").notNull(),
    totalCents: integer("total_cents").notNull(),
    note: text().notNull().default(""),
    estimatedReadyAt: instant("estimated_ready_at").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    requestHash: text("request_hash").notNull(),
    version: integer().notNull().default(1),
    createdAt: instant("created_at").notNull(),
    updatedAt: instant("updated_at").notNull(),
  },
  (t) => [
    unique("orders_tenant_id").on(t.restaurantId, t.id),
    unique("orders_idempotency_key").on(t.restaurantId, t.idempotencyKey),
    unique("orders_quote").on(t.quoteId),
    index("orders_recent").on(t.restaurantId, t.createdAt),
    foreignKey({
      name: "orders_customer_fk",
      columns: [t.restaurantId, t.customerId],
      foreignColumns: [customers.restaurantId, customers.id],
    }),
    foreignKey({
      name: "orders_quote_fk",
      columns: [t.restaurantId, t.quoteId],
      foreignColumns: [quotes.restaurantId, quotes.id],
    }),
    check("orders_total_adds_up", sql`${t.totalCents} = ${t.subtotalCents} + ${t.deliveryFeeCents}`),
    check(
      "orders_pickup_has_no_fee",
      sql`${t.fulfillmentType} = 'delivery' or ${t.deliveryFeeCents} = 0`,
    ),
  ],
);

/** Snapshot of what was sold. Never joined back to the menu for display. */
export const orderItems = pgTable(
  "order_items",
  {
    restaurantId: uuid("restaurant_id").notNull(),
    orderId: uuid("order_id").notNull(),
    lineNumber: integer("line_number").notNull(),
    menuItemId: uuid("menu_item_id").notNull(),
    name: text().notNull(),
    unitPriceCents: integer("unit_price_cents").notNull(),
    quantity: integer().notNull(),
    lineTotalCents: integer("line_total_cents").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.orderId, t.lineNumber] }),
    foreignKey({
      name: "order_items_order_fk",
      columns: [t.restaurantId, t.orderId],
      foreignColumns: [orders.restaurantId, orders.id],
    }),
    foreignKey({
      name: "order_items_menu_item_fk",
      columns: [t.restaurantId, t.menuItemId],
      foreignColumns: [menuItems.restaurantId, menuItems.id],
    }),
    check("order_items_quantity_range", sql`${t.quantity} between 1 and 99`),
    check("order_items_line_total", sql`${t.lineTotalCents} = ${t.unitPriceCents} * ${t.quantity}`),
  ],
);

/** Append-only history. version equals the order's version after the event. */
export const orderEvents = pgTable(
  "order_events",
  {
    restaurantId: uuid("restaurant_id").notNull(),
    orderId: uuid("order_id").notNull(),
    version: integer().notNull(),
    type: orderEventType().notNull(),
    fromStatus: orderStatus("from_status"),
    toStatus: orderStatus("to_status").notNull(),
    actor: text().notNull(),
    reason: text(),
    proposalId: uuid("proposal_id"),
    createdAt: instant("created_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.orderId, t.version] }),
    foreignKey({
      name: "order_events_order_fk",
      columns: [t.restaurantId, t.orderId],
      foreignColumns: [orders.restaurantId, orders.id],
    }),
    foreignKey({
      name: "order_events_proposal_fk",
      columns: [t.restaurantId, t.proposalId],
      foreignColumns: [agentProposals.restaurantId, agentProposals.id],
    }),
  ],
);
