import { and, asc, eq } from "drizzle-orm";
import type { z } from "zod";
import type { Executor } from "../db/client.ts";
import { agentProposals } from "../db/schema.ts";
import type { Context } from "./context.ts";
import { DomainError, notFound } from "./errors.ts";
import type { OrderAction } from "./lifecycle.ts";
import { formatAmount } from "./money.ts";
import { applyOrderAction, getOrder, planOrderAction } from "./orders.ts";
import { orderActionInputSchema, parseInput, type SettingsPatch } from "./schemas.ts";
import { getSettings, planSettingsChange, updateSettings } from "./settings.ts";

export type Proposal = typeof agentProposals.$inferSelect;
type OrderChange = Omit<z.input<typeof orderActionInputSchema>, "expectedVersion">;

/** Setting names as the operator knows them. */
const LABELS: Record<string, string> = {
  acceptingOrders: "Accepting orders",
  pickupEnabled: "Pickup",
  deliveryEnabled: "Delivery",
  timezone: "Timezone",
  preparationMinutes: "Preparation time",
  pickupMinimumCents: "Pickup minimum",
  deliveryMinimumCents: "Delivery minimum",
  deliveryFeeCents: "Delivery fee",
  autoAccept: "Auto-accept",
};
const labelFor = (field: string) => LABELS[field] ?? field.replace("weeklyHours.", "Hours on ");

const LIFETIME_MS = 15 * 60_000;

/** Which chat turn a proposal belongs to. */
export interface ProposalSource {
  conversationId: string;
  runId: string;
}

/**
 * Stores a change for an operator to review. It is validated in full first, so
 * an impossible change is refused now instead of after someone confirms it.
 */
export async function proposeSettingsChange(
  ctx: Context,
  source: ProposalSource,
  patch: SettingsPatch,
): Promise<Proposal> {
  const current = await getSettings(ctx);
  const { changes } = planSettingsChange(current, patch);
  if (Object.keys(changes).length === 0) {
    throw new DomainError("rejected", "nothing_to_change", "The settings already have these values.");
  }
  return store(ctx, source, {
    kind: "settings_change",
    orderId: null,
    change: patch,
    observedVersion: current.version,
    preview: Object.entries(changes).map(([field, { before, after }]) => ({
      field: labelFor(field),
      before: show(field, before),
      after: show(field, after),
    })),
  });
}

export async function proposeOrderAction(
  ctx: Context,
  source: ProposalSource,
  orderId: string,
  input: { action: OrderAction; reason?: string },
): Promise<Proposal> {
  const change = parseInput(orderActionInputSchema.omit({ expectedVersion: true }), input);
  const order = await getOrder(ctx, orderId);
  const toStatus = planOrderAction(order.status, change.action);
  return store(ctx, source, {
    kind: "order_action",
    orderId,
    change,
    observedVersion: order.version,
    preview: [
      {
        field: `Order …${orderId.slice(-4)}, ${order.customerName}, ${order.fulfillmentType}, ${formatAmount(order.totalCents)}`,
        before: order.status,
        after: toStatus,
      },
      ...(change.reason ? [{ field: "Recorded reason", before: "none", after: change.reason }] : []),
    ],
  });
}

function show(field: string, value: unknown): string {
  if (value === null) return "closed";
  if (typeof value === "boolean") return value ? "on" : "off";
  if (field.endsWith("Cents")) return formatAmount(value as number);
  if (field === "preparationMinutes") return `${value} minutes`;
  return String(value);
}

type NewProposal = Pick<Proposal, "kind" | "orderId" | "change" | "observedVersion" | "preview">;

async function store(ctx: Context, source: ProposalSource, proposal: NewProposal): Promise<Proposal> {
  const now = ctx.clock.now();
  return ctx.db.transaction(async (tx) => {
    // A newer proposal for the same target replaces the older one in this chat.
    const sameTarget = and(
      eq(agentProposals.restaurantId, ctx.restaurantId),
      eq(agentProposals.conversationId, source.conversationId),
      eq(agentProposals.status, "pending"),
      proposal.orderId
        ? eq(agentProposals.orderId, proposal.orderId)
        : eq(agentProposals.kind, "settings_change"),
    );
    await tx
      .update(agentProposals)
      .set({ status: "superseded", decidedAt: now, outcomeMessage: "Replaced by a newer proposal. Nothing was changed." })
      .where(sameTarget);
    const [row] = await tx
      .insert(agentProposals)
      .values({
        ...proposal,
        ...source,
        id: crypto.randomUUID(),
        restaurantId: ctx.restaurantId,
        status: "pending",
        createdAt: now,
        expiresAt: new Date(now.getTime() + LIFETIME_MS),
      })
      .returning();
    return row!;
  });
}

const EXPIRED = "This proposal expired before it was confirmed. Nothing was changed.";

/** Shows a pending proposal as expired once its time has passed, before any write says so. */
function present(ctx: Context, row: Proposal): Proposal {
  return row.status === "pending" && row.expiresAt <= ctx.clock.now()
    ? { ...row, status: "expired", outcomeMessage: EXPIRED }
    : row;
}

export async function getProposal(ctx: Context, id: string): Promise<Proposal> {
  return present(ctx, await loadProposal(ctx.db, ctx.restaurantId, id));
}

export async function listProposals(ctx: Context, conversationId: string): Promise<Proposal[]> {
  const rows = await ctx.db
    .select()
    .from(agentProposals)
    .where(
      and(
        eq(agentProposals.restaurantId, ctx.restaurantId),
        eq(agentProposals.conversationId, conversationId),
      ),
    )
    .orderBy(asc(agentProposals.createdAt), asc(agentProposals.id));
  return rows.map((row) => present(ctx, row));
}

async function loadProposal(db: Executor, restaurantId: string, id: string, lock?: "update"): Promise<Proposal> {
  const query = db
    .select()
    .from(agentProposals)
    .where(and(eq(agentProposals.restaurantId, restaurantId), eq(agentProposals.id, id)));
  const [row] = await (lock ? query.for(lock) : query);
  if (!row) throw notFound("proposal");
  return row;
}

/**
 * Executes the stored change. Reached only from an operator's HTTP request; no
 * agent tool calls it.
 *
 * The change and its recorded outcome commit together. A second confirmation
 * waits for the lock, finds the outcome and returns it without acting again.
 * An unexpected failure rolls everything back, leaving the proposal pending.
 */
export async function confirmProposal(ctx: Context, id: string): Promise<Proposal> {
  const settled = await ctx.db.transaction(async (tx) => {
    const proposal = present(ctx, await loadProposal(tx, ctx.restaurantId, id, "update"));
    const settle = async (status: Proposal["status"], outcomeMessage: string) => {
      const [row] = await tx
        .update(agentProposals)
        .set({ status, outcomeMessage, decidedAt: ctx.clock.now(), decidedBy: ctx.actor })
        .where(eq(agentProposals.id, id))
        .returning();
      return row!;
    };
    if (proposal.status !== "pending") return proposal;

    try {
      // A nested transaction is a savepoint: a refusal undoes the change but
      // still lets this transaction record what happened.
      await tx.transaction((savepoint) => execute({ ...ctx, db: savepoint, proposalId: id }, proposal));
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
      return error.code === "version_conflict"
        ? settle("stale", `Nothing was changed. ${error.message}`)
        : settle("failed", `Nothing was changed. ${error.message}`);
    }
    return settle("executed", describeExecuted(proposal));
  });

  if (settled.status === "executed") return settled;
  throw new DomainError(
    "conflict",
    "proposal_not_executed",
    settled.outcomeMessage ?? "This proposal was not executed.",
    { status: settled.status },
  );
}

async function execute(ctx: Context, proposal: Proposal): Promise<void> {
  if (proposal.kind === "settings_change") {
    await updateSettings(ctx, {
      patch: proposal.change as SettingsPatch,
      expectedVersion: proposal.observedVersion,
    });
  } else {
    await applyOrderAction(ctx, proposal.orderId!, {
      ...(proposal.change as OrderChange),
      expectedVersion: proposal.observedVersion,
    });
  }
}

const describeExecuted = (proposal: Proposal) =>
  `Done. ${proposal.preview.map((p) => `${p.field}: ${p.before} → ${p.after}`).join("; ")}.`;

export async function rejectProposal(ctx: Context, id: string): Promise<Proposal> {
  return ctx.db.transaction(async (tx) => {
    const proposal = present(ctx, await loadProposal(tx, ctx.restaurantId, id, "update"));
    if (proposal.status === "rejected") return proposal;
    if (proposal.status !== "pending") {
      throw new DomainError("conflict", "proposal_not_pending", `This proposal is already ${proposal.status}.`, {
        status: proposal.status,
      });
    }
    const [row] = await tx
      .update(agentProposals)
      .set({
        status: "rejected",
        outcomeMessage: "Rejected by the operator. Nothing was changed.",
        decidedAt: ctx.clock.now(),
        decidedBy: ctx.actor,
      })
      .where(eq(agentProposals.id, id))
      .returning();
    return row!;
  });
}
