import { createRoute, z } from "@hono/zod-openapi";
import { createConversation, getConversation, getRun, runTurn } from "../../agent/run.ts";
import { confirmProposal, getProposal, rejectProposal } from "../../domain/proposals.ts";
import type { App } from "../app.ts";
import { errors, json, jsonBody } from "../openapi.ts";
import * as S from "../schemas.ts";
import { omitTenant, wire } from "../wire.ts";

const id = z.object({ id: z.uuid() });

const withoutTenant = ({ proposals, ...conversation }: Awaited<ReturnType<typeof getConversation>>) => ({
  ...conversation,
  proposals: proposals.map(omitTenant),
});

export function registerAssistantRoutes(app: App) {
  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/assistant/conversations",
      operationId: "createConversation",
      responses: { 201: json(S.Conversation, "Empty conversation"), ...errors() },
    }),
    async (c) => c.json(wire(withoutTenant(await createConversation(c.var.ctx))), 201),
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/assistant/conversations/{id}",
      operationId: "getConversation",
      request: { params: id },
      responses: { 200: json(S.Conversation, "Turns, tool calls and proposals"), ...errors(404) },
    }),
    async (c) =>
      c.json(wire(withoutTenant(await getConversation(c.var.ctx, c.req.valid("param").id))), 200),
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/assistant/conversations/{id}/messages",
      operationId: "sendMessage",
      description: "Runs one assistant turn. It can read data and store proposals, and never changes settings or orders.",
      request: { params: id, body: jsonBody(S.ChatMessage) },
      responses: { 200: json(S.Run, "The finished turn"), ...errors(404, 409, 503) },
    }),
    async (c) => {
      const agent = c.var.agent;
      if (!agent) {
        return c.json(
          {
            error: {
              code: "model_not_configured",
              message: "Chat needs a model key. See the README. Everything else works without one.",
              details: {},
            },
          },
          503,
        ) as never;
      }
      const run = await runTurn(c.var.ctx, agent, c.req.valid("param").id, c.req.valid("json").message);
      return c.json(wire(run), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/assistant/runs/{id}",
      operationId: "getRun",
      request: { params: id },
      responses: { 200: json(S.Run, "One turn with every tool call and result"), ...errors(404) },
    }),
    async (c) => c.json(wire(await getRun(c.var.ctx, c.req.valid("param").id)), 200),
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/assistant/proposals/{id}",
      operationId: "getProposal",
      request: { params: id },
      responses: { 200: json(S.Proposal, "One proposal"), ...errors(404) },
    }),
    async (c) => c.json(wire(omitTenant(await getProposal(c.var.ctx, c.req.valid("param").id))), 200),
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/assistant/proposals/{id}/confirm",
      operationId: "confirmProposal",
      description:
        "The operator's approval. Executes exactly the stored change, once. Takes no body, so the change cannot be altered here.",
      request: { params: id },
      responses: { 200: json(S.Proposal, "Executed, now or by an earlier confirmation"), ...errors(404, 409) },
    }),
    async (c) => c.json(wire(omitTenant(await confirmProposal(c.var.ctx, c.req.valid("param").id))), 200),
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/assistant/proposals/{id}/reject",
      operationId: "rejectProposal",
      request: { params: id },
      responses: { 200: json(S.Proposal, "Rejected proposal"), ...errors(404, 409) },
    }),
    async (c) => c.json(wire(omitTenant(await rejectProposal(c.var.ctx, c.req.valid("param").id))), 200),
  );
}
