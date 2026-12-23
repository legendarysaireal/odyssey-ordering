CREATE TYPE "public"."fulfillment_type" AS ENUM('pickup', 'delivery');--> statement-breakpoint
CREATE TYPE "public"."order_action" AS ENUM('accept', 'reject', 'start_preparing', 'mark_ready', 'complete', 'cancel');--> statement-breakpoint
CREATE TYPE "public"."order_event_type" AS ENUM('created', 'accept', 'reject', 'start_preparing', 'mark_ready', 'complete', 'cancel');--> statement-breakpoint
CREATE TYPE "public"."order_status" AS ENUM('pending', 'accepted', 'preparing', 'ready', 'completed', 'rejected', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."proposal_kind" AS ENUM('settings_change', 'order_action');--> statement-breakpoint
CREATE TYPE "public"."proposal_status" AS ENUM('pending', 'executed', 'rejected', 'stale', 'failed', 'expired', 'superseded');--> statement-breakpoint
CREATE TYPE "public"."run_outcome" AS ENUM('answered', 'proposal_pending', 'tool_failed', 'limit_reached', 'model_error', 'interrupted');--> statement-breakpoint
CREATE TYPE "public"."run_status" AS ENUM('running', 'finished');--> statement-breakpoint
CREATE TABLE "agent_conversations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"restaurant_id" uuid NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "conversations_tenant_id" UNIQUE("restaurant_id","id")
);
--> statement-breakpoint
CREATE TABLE "agent_proposals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"restaurant_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"kind" "proposal_kind" NOT NULL,
	"order_id" uuid,
	"change" jsonb NOT NULL,
	"preview" jsonb NOT NULL,
	"observed_version" integer NOT NULL,
	"status" "proposal_status" NOT NULL,
	"outcome_message" text,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_by" text,
	CONSTRAINT "proposals_tenant_id" UNIQUE("restaurant_id","id"),
	CONSTRAINT "proposals_order_target" CHECK (("agent_proposals"."kind" = 'order_action') = ("agent_proposals"."order_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "agent_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"restaurant_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"user_message" text NOT NULL,
	"assistant_message" text,
	"model" text NOT NULL,
	"status" "run_status" NOT NULL,
	"outcome" "run_outcome",
	"error_detail" text,
	"steps" integer DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "runs_tenant_id" UNIQUE("restaurant_id","id"),
	CONSTRAINT "runs_sequence" UNIQUE("conversation_id","sequence")
);
--> statement-breakpoint
CREATE TABLE "agent_tool_calls" (
	"run_id" uuid NOT NULL,
	"restaurant_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"tool_name" text NOT NULL,
	"input" jsonb NOT NULL,
	"result" jsonb NOT NULL,
	"ok" boolean NOT NULL,
	"attempts" integer DEFAULT 1 NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"duration_ms" integer NOT NULL,
	CONSTRAINT "agent_tool_calls_run_id_sequence_pk" PRIMARY KEY("run_id","sequence")
);
--> statement-breakpoint
CREATE TABLE "api_tokens" (
	"id" uuid PRIMARY KEY NOT NULL,
	"restaurant_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"label" text NOT NULL,
	CONSTRAINT "api_tokens_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "customers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"restaurant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"phone" text,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "customers_tenant_id" UNIQUE("restaurant_id","id")
);
--> statement-breakpoint
CREATE TABLE "menu_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"restaurant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"price_cents" integer NOT NULL,
	"available" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "menu_items_tenant_id" UNIQUE("restaurant_id","id"),
	CONSTRAINT "menu_items_price_range" CHECK ("menu_items"."price_cents" between 0 and 100000)
);
--> statement-breakpoint
CREATE TABLE "opening_windows" (
	"restaurant_id" uuid NOT NULL,
	"weekday" integer NOT NULL,
	"opens_minute" integer NOT NULL,
	"closes_minute" integer NOT NULL,
	CONSTRAINT "opening_windows_restaurant_id_weekday_pk" PRIMARY KEY("restaurant_id","weekday"),
	CONSTRAINT "window_weekday_range" CHECK ("opening_windows"."weekday" between 1 and 7),
	CONSTRAINT "window_opens_range" CHECK ("opening_windows"."opens_minute" between 0 and 1439),
	CONSTRAINT "window_closes_range" CHECK ("opening_windows"."closes_minute" between 0 and 1440),
	CONSTRAINT "window_not_empty" CHECK ("opening_windows"."opens_minute" <> "opening_windows"."closes_minute")
);
--> statement-breakpoint
CREATE TABLE "order_events" (
	"restaurant_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"type" "order_event_type" NOT NULL,
	"from_status" "order_status",
	"to_status" "order_status" NOT NULL,
	"actor" text NOT NULL,
	"reason" text,
	"proposal_id" uuid,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "order_events_order_id_version_pk" PRIMARY KEY("order_id","version")
);
--> statement-breakpoint
CREATE TABLE "order_items" (
	"restaurant_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"line_number" integer NOT NULL,
	"menu_item_id" uuid NOT NULL,
	"name" text NOT NULL,
	"unit_price_cents" integer NOT NULL,
	"quantity" integer NOT NULL,
	"line_total_cents" integer NOT NULL,
	CONSTRAINT "order_items_order_id_line_number_pk" PRIMARY KEY("order_id","line_number"),
	CONSTRAINT "order_items_quantity_range" CHECK ("order_items"."quantity" between 1 and 99),
	CONSTRAINT "order_items_line_total" CHECK ("order_items"."line_total_cents" = "order_items"."unit_price_cents" * "order_items"."quantity")
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"restaurant_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"quote_id" uuid NOT NULL,
	"fulfillment_type" "fulfillment_type" NOT NULL,
	"status" "order_status" NOT NULL,
	"subtotal_cents" integer NOT NULL,
	"delivery_fee_cents" integer NOT NULL,
	"total_cents" integer NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"estimated_ready_at" timestamp with time zone NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "orders_tenant_id" UNIQUE("restaurant_id","id"),
	CONSTRAINT "orders_idempotency_key" UNIQUE("restaurant_id","idempotency_key"),
	CONSTRAINT "orders_quote" UNIQUE("quote_id"),
	CONSTRAINT "orders_total_adds_up" CHECK ("orders"."total_cents" = "orders"."subtotal_cents" + "orders"."delivery_fee_cents"),
	CONSTRAINT "orders_pickup_has_no_fee" CHECK ("orders"."fulfillment_type" = 'delivery' or "orders"."delivery_fee_cents" = 0)
);
--> statement-breakpoint
CREATE TABLE "quote_items" (
	"restaurant_id" uuid NOT NULL,
	"quote_id" uuid NOT NULL,
	"line_number" integer NOT NULL,
	"menu_item_id" uuid NOT NULL,
	"name" text NOT NULL,
	"unit_price_cents" integer NOT NULL,
	"quantity" integer NOT NULL,
	"line_total_cents" integer NOT NULL,
	CONSTRAINT "quote_items_quote_id_line_number_pk" PRIMARY KEY("quote_id","line_number"),
	CONSTRAINT "quote_items_quantity_range" CHECK ("quote_items"."quantity" between 1 and 99),
	CONSTRAINT "quote_items_line_total" CHECK ("quote_items"."line_total_cents" = "quote_items"."unit_price_cents" * "quote_items"."quantity")
);
--> statement-breakpoint
CREATE TABLE "quotes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"restaurant_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"fulfillment_type" "fulfillment_type" NOT NULL,
	"subtotal_cents" integer NOT NULL,
	"delivery_fee_cents" integer NOT NULL,
	"total_cents" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "quotes_tenant_id" UNIQUE("restaurant_id","id"),
	CONSTRAINT "quotes_total_adds_up" CHECK ("quotes"."total_cents" = "quotes"."subtotal_cents" + "quotes"."delivery_fee_cents")
);
--> statement-breakpoint
CREATE TABLE "restaurant_settings" (
	"restaurant_id" uuid PRIMARY KEY NOT NULL,
	"accepting_orders" boolean NOT NULL,
	"pickup_enabled" boolean NOT NULL,
	"delivery_enabled" boolean NOT NULL,
	"timezone" text NOT NULL,
	"preparation_minutes" integer NOT NULL,
	"pickup_minimum_cents" integer NOT NULL,
	"delivery_minimum_cents" integer NOT NULL,
	"delivery_fee_cents" integer NOT NULL,
	"auto_accept" boolean NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "settings_preparation_range" CHECK ("restaurant_settings"."preparation_minutes" between 0 and 1440),
	CONSTRAINT "settings_pickup_minimum_range" CHECK ("restaurant_settings"."pickup_minimum_cents" between 0 and 1000000),
	CONSTRAINT "settings_delivery_minimum_range" CHECK ("restaurant_settings"."delivery_minimum_cents" between 0 and 1000000),
	CONSTRAINT "settings_delivery_fee_range" CHECK ("restaurant_settings"."delivery_fee_cents" between 0 and 1000000)
);
--> statement-breakpoint
CREATE TABLE "restaurants" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"currency" text DEFAULT 'EUR' NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settings_changes" (
	"restaurant_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"actor" text NOT NULL,
	"changes" jsonb NOT NULL,
	"proposal_id" uuid,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "settings_changes_restaurant_id_version_pk" PRIMARY KEY("restaurant_id","version")
);
--> statement-breakpoint
ALTER TABLE "agent_conversations" ADD CONSTRAINT "agent_conversations_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_proposals" ADD CONSTRAINT "proposals_run_fk" FOREIGN KEY ("restaurant_id","run_id") REFERENCES "public"."agent_runs"("restaurant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_proposals" ADD CONSTRAINT "proposals_conversation_fk" FOREIGN KEY ("restaurant_id","conversation_id") REFERENCES "public"."agent_conversations"("restaurant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "runs_conversation_fk" FOREIGN KEY ("restaurant_id","conversation_id") REFERENCES "public"."agent_conversations"("restaurant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_tool_calls" ADD CONSTRAINT "tool_calls_run_fk" FOREIGN KEY ("restaurant_id","run_id") REFERENCES "public"."agent_runs"("restaurant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opening_windows" ADD CONSTRAINT "opening_windows_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_events" ADD CONSTRAINT "order_events_order_fk" FOREIGN KEY ("restaurant_id","order_id") REFERENCES "public"."orders"("restaurant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_events" ADD CONSTRAINT "order_events_proposal_fk" FOREIGN KEY ("restaurant_id","proposal_id") REFERENCES "public"."agent_proposals"("restaurant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_fk" FOREIGN KEY ("restaurant_id","order_id") REFERENCES "public"."orders"("restaurant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_menu_item_fk" FOREIGN KEY ("restaurant_id","menu_item_id") REFERENCES "public"."menu_items"("restaurant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_customer_fk" FOREIGN KEY ("restaurant_id","customer_id") REFERENCES "public"."customers"("restaurant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_quote_fk" FOREIGN KEY ("restaurant_id","quote_id") REFERENCES "public"."quotes"("restaurant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_items" ADD CONSTRAINT "quote_items_quote_fk" FOREIGN KEY ("restaurant_id","quote_id") REFERENCES "public"."quotes"("restaurant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_items" ADD CONSTRAINT "quote_items_menu_item_fk" FOREIGN KEY ("restaurant_id","menu_item_id") REFERENCES "public"."menu_items"("restaurant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_customer_fk" FOREIGN KEY ("restaurant_id","customer_id") REFERENCES "public"."customers"("restaurant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "restaurant_settings" ADD CONSTRAINT "restaurant_settings_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settings_changes" ADD CONSTRAINT "settings_changes_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settings_changes" ADD CONSTRAINT "settings_changes_proposal_fk" FOREIGN KEY ("restaurant_id","proposal_id") REFERENCES "public"."agent_proposals"("restaurant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "runs_one_running" ON "agent_runs" USING btree ("conversation_id") WHERE "agent_runs"."status" = 'running';--> statement-breakpoint
CREATE INDEX "orders_recent" ON "orders" USING btree ("restaurant_id","created_at");