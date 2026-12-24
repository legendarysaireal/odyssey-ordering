import { and, asc, eq, sql } from "drizzle-orm";
import { APICallError, generateText, isStepCount, RetryError, type LanguageModel, type ModelMessage } from "ai";
import { agentConversations, agentRuns, agentToolCalls } from "../db/schema.ts";
import type { Context } from "../domain/context.ts";
import { DomainError, notFound } from "../domain/errors.ts";
import { listProposals, type Proposal } from "../domain/proposals.ts";
import { buildInstructions } from "./prompt.ts";
import { createTools, type RunTool, type ToolResult } from "./tools.ts";

export interface AgentModel {
  name: string;
  model: LanguageModel;
}

export const MAX_STEPS = 8;
const TURN_TIMEOUT_MS = 60_000;
/** A turn still marked running after this long lost its process. */
const ABANDONED_AFTER_MS = 2 * TURN_TIMEOUT_MS;
const HISTORY_TURNS = 20;

type RunRow = typeof agentRuns.$inferSelect;
export type ToolCall = Omit<typeof agentToolCalls.$inferSelect, "restaurantId" | "runId">;
export type Run = Omit<RunRow, "restaurantId"> & { toolCalls: ToolCall[]; summary: string };
export interface Conversation {
  id: string;
  createdAt: Date;
  runs: Run[];
  proposals: Proposal[];
}

export async function createConversation(ctx: Context): Promise<Conversation> {
  const id = crypto.randomUUID();
  const createdAt = ctx.clock.now();
  await ctx.db
    .insert(agentConversations)
    .values({ id, restaurantId: ctx.restaurantId, createdBy: ctx.actor, createdAt });
  return { id, createdAt, runs: [], proposals: [] };
}

export async function getConversation(ctx: Context, id: string): Promise<Conversation> {
  const [row] = await ctx.db
    .select()
    .from(agentConversations)
    .where(and(eq(agentConversations.restaurantId, ctx.restaurantId), eq(agentConversations.id, id)));
  if (!row) throw notFound("conversation");
  const runs = await ctx.db
    .select()
    .from(agentRuns)
    .where(eq(agentRuns.conversationId, id))
    .orderBy(asc(agentRuns.sequence));
  const calls = await ctx.db
    .select({ call: agentToolCalls })
    .from(agentToolCalls)
    .innerJoin(agentRuns, eq(agentRuns.id, agentToolCalls.runId))
    .where(eq(agentRuns.conversationId, id))
    .orderBy(asc(agentToolCalls.sequence));
  const proposals = await listProposals(ctx, id);
  return {
    id,
    createdAt: row.createdAt,
    runs: runs.map((run) =>
      present(ctx, run, calls.map((c) => c.call).filter((c) => c.runId === run.id), proposals),
    ),
    proposals,
  };
}

export async function getRun(ctx: Context, id: string): Promise<Run> {
  const [row] = await ctx.db
    .select()
    .from(agentRuns)
    .where(and(eq(agentRuns.restaurantId, ctx.restaurantId), eq(agentRuns.id, id)));
  if (!row) throw notFound("run");
  const conversation = await getConversation(ctx, row.conversationId);
  return conversation.runs.find((run) => run.id === id)!;
}

function present(
  ctx: Context,
  row: RunRow,
  calls: (typeof agentToolCalls.$inferSelect)[],
  proposals: Proposal[],
): Run {
  const { restaurantId: _, ...run } = row;
  const abandoned = row.status === "running" && isAbandoned(ctx, row);
  const mine = proposals.filter((p) => p.runId === row.id);
  return {
    ...run,
    ...(abandoned ? { status: "finished" as const, outcome: "interrupted" as const } : {}),
    toolCalls: calls.map(({ restaurantId: _r, runId: _i, ...call }) => call),
    summary: summarize(mine),
  };
}

const isAbandoned = (ctx: Context, run: RunRow) =>
  ctx.clock.now().getTime() - run.startedAt.getTime() > ABANDONED_AFTER_MS;

/** Written by code from stored records, so it stays true whatever the model says. */
function summarize(proposals: Proposal[]): string {
  if (proposals.length === 0) return "This turn changed nothing.";
  const waiting = proposals.filter((p) => p.status === "pending").length;
  const stored = `This turn stored ${proposals.length === 1 ? "1 proposal" : `${proposals.length} proposals`} and changed nothing by itself.`;
  return waiting > 0 ? `${stored} ${waiting} waiting for confirmation.` : stored;
}

/** One chat turn. Always ends with a stored outcome, including when the model fails. */
export async function runTurn(
  ctx: Context,
  agent: AgentModel,
  conversationId: string,
  message: string,
): Promise<Run> {
  const conversation = await getConversation(ctx, conversationId);
  const runId = await startRun(ctx, agent, conversationId, message);
  const recorder = createRecorder(ctx, runId);

  let steps = 0;
  let finish: { outcome: NonNullable<RunRow["outcome"]>; text: string; errorDetail?: string };
  try {
    const result = await generateText({
      model: agent.model,
      instructions: buildInstructions(conversation.proposals),
      messages: [...toMessages(conversation.runs), { role: "user", content: message }],
      tools: createTools(ctx, { conversationId, runId }, recorder.run),
      stopWhen: [isStepCount(MAX_STEPS), () => recorder.repeatedFailure !== null],
      maxRetries: 1,
      abortSignal: AbortSignal.timeout(TURN_TIMEOUT_MS),
      onStepEnd: async (step) => {
        steps += 1;
        // Unknown tools and malformed input never reach a tool body, so record them here.
        for (const call of step.toolCalls) {
          if (call.dynamic && call.invalid) await recorder.recordInvalid(call.toolName, call.input);
        }
      },
    });
    if (recorder.repeatedFailure) {
      finish = {
        outcome: "tool_failed",
        text: `I stopped because the same step failed twice: ${recorder.repeatedFailure} I made no changes.`,
      };
    } else if (result.finishReason === "tool-calls") {
      finish = { outcome: "limit_reached", text: "I stopped after reaching the step limit for one message. I made no changes." };
    } else if (result.text.trim() === "") {
      finish = { outcome: "model_error", text: "The language model returned no answer. I made no changes." };
    } else {
      finish = { outcome: recorder.lastCallBroke ? "tool_failed" : "answered", text: result.text.trim() };
    }
  } catch (error) {
    logModelError(error);
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    finish = timedOut
      ? { outcome: "limit_reached", text: "I stopped because this took too long. I made no changes." }
      : {
          outcome: "model_error",
          text: "The language model could not be reached or refused the request. I made no changes.",
          errorDetail: error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 500) : "unknown error",
        };
  }

  const pending = (await listProposals(ctx, conversationId)).some(
    (p) => p.runId === runId && p.status === "pending",
  );
  const outcome = pending && finish.outcome === "answered" ? "proposal_pending" : finish.outcome;
  await ctx.db
    .update(agentRuns)
    .set({
      status: "finished",
      outcome,
      assistantMessage: storable(finish.text),
      errorDetail: finish.errorDetail ?? null,
      steps,
      finishedAt: ctx.clock.now(),
    })
    .where(eq(agentRuns.id, runId));
  return getRun(ctx, runId);
}

/** Logs the provider's own explanation. Request headers are left out because they hold the key. */
function logModelError(error: unknown) {
  const cause = RetryError.isInstance(error) ? error.lastError : error;
  console.error("model request failed", APICallError.isInstance(cause)
    ? { status: cause.statusCode, response: cause.responseBody?.slice(0, 1000) }
    : cause);
}

async function startRun(ctx: Context, agent: AgentModel, conversationId: string, userMessage: string): Promise<string> {
  return ctx.db.transaction(async (tx) => {
    // Locking the conversation makes simultaneous messages queue here.
    await tx.select().from(agentConversations).where(eq(agentConversations.id, conversationId)).for("update");
    const [running] = await tx
      .select()
      .from(agentRuns)
      .where(and(eq(agentRuns.conversationId, conversationId), eq(agentRuns.status, "running")));
    const now = ctx.clock.now();
    if (running && !isAbandoned(ctx, running)) {
      throw new DomainError("conflict", "turn_in_progress", "The assistant is still working on the previous message.", {
        runId: running.id,
      });
    }
    if (running) {
      await tx
        .update(agentRuns)
        .set({ status: "finished", outcome: "interrupted", finishedAt: now })
        .where(eq(agentRuns.id, running.id));
    }
    const [last] = await tx
      .select({ sequence: sql<number>`coalesce(max(${agentRuns.sequence}), 0)::int` })
      .from(agentRuns)
      .where(eq(agentRuns.conversationId, conversationId));
    const id = crypto.randomUUID();
    await tx.insert(agentRuns).values({
      id,
      restaurantId: ctx.restaurantId,
      conversationId,
      sequence: last!.sequence + 1,
      userMessage,
      model: agent.name,
      status: "running",
      startedAt: now,
    });
    return id;
  });
}

const toMessages = (runs: Run[]): ModelMessage[] =>
  runs.slice(-HISTORY_TURNS).flatMap((run) => [
    { role: "user" as const, content: run.userMessage },
    { role: "assistant" as const, content: run.assistantMessage ?? "(This turn was interrupted.)" },
  ]);

/** Model output can hold characters PostgreSQL refuses. Replace them so the record is never lost. */
function storable<T>(value: T): T {
  if (typeof value === "string") return value.replaceAll("\0", "\uFFFD").toWellFormed() as T;
  if (Array.isArray(value)) return value.map(storable) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [storable(k), storable(v)])) as T;
  }
  return value;
}

/** Stores every tool call and decides when repeated failure must end the turn. */
function createRecorder(ctx: Context, runId: string) {
  let sequence = 0;
  const failures = new Map<string, number>();
  const state = {
    repeatedFailure: null as string | null,
    /** True when the latest call failed unexpectedly, as opposed to being refused by a rule. */
    lastCallBroke: false,
  };

  const record = async (
    entry: { sequence: number; toolName: string; input: unknown; attempts: number; startedAt: Date; durationMs: number },
    result: ToolResult,
    broke: boolean,
  ) => {
    state.lastCallBroke = broke;
    if (!result.ok) {
      const signature = JSON.stringify([entry.toolName, entry.input]);
      const count = (failures.get(signature) ?? 0) + 1;
      failures.set(signature, count);
      if (count >= 2) state.repeatedFailure = result.error.message;
    }
    await ctx.db.insert(agentToolCalls).values({
      ...entry,
      input: storable(entry.input ?? null),
      result: storable(result),
      ok: result.ok,
      runId,
      restaurantId: ctx.restaurantId,
    });
  };

  const run: RunTool = async (toolName, input, kind, body) => {
    const mySequence = ++sequence;
    const startedAt = ctx.clock.now();
    const started = performance.now();
    // Only reads are retried. A proposal whose response was lost may exist already.
    const maxAttempts = kind === "read" ? 2 : 1;
    let attempts = 0;
    let result: ToolResult;
    let broke = false;
    for (;;) {
      attempts += 1;
      try {
        result = { ok: true, data: await body() };
        break;
      } catch (error) {
        if (error instanceof DomainError) {
          result = { ok: false, error: { code: error.code, message: error.message, details: error.details } };
          break;
        }
        if (attempts < maxAttempts) continue;
        console.error(`tool ${toolName} failed`, error);
        broke = true;
        result = {
          ok: false,
          error: { code: "tool_failure", message: `${toolName} failed unexpectedly and returned no result.` },
        };
        break;
      }
    }
    const durationMs = Math.round(performance.now() - started);
    await record({ sequence: mySequence, toolName, input, attempts, startedAt, durationMs }, result, broke);
    return result;
  };

  return Object.assign(state, {
    run,
    recordInvalid: (toolName: string, input: unknown) =>
      record(
        { sequence: ++sequence, toolName, input, attempts: 1, startedAt: ctx.clock.now(), durationMs: 0 },
        { ok: false, error: { code: "invalid_tool_call", message: `${toolName} is not an available tool, or its input was not valid.` } },
        false,
      ),
  });
}
