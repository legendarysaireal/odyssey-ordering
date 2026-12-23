import { OpenAPIHono } from "@hono/zod-openapi";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import type { AgentModel } from "../agent/run.ts";
import type { Db } from "../db/client.ts";
import type { Clock } from "../domain/clock.ts";
import type { Context as DomainContext } from "../domain/context.ts";
import { DomainError, type ErrorKind } from "../domain/errors.ts";
import { invalidInput } from "../domain/schemas.ts";
import { authenticate } from "./auth.ts";
import { registerAssistantRoutes } from "./routes/assistant.ts";
import { registerOrderingRoutes } from "./routes/ordering.ts";
import { registerRestaurantRoutes } from "./routes/restaurant.ts";

export interface Deps {
  db: Db;
  clock: Clock;
  /** Null when no model key is configured. Everything except chat still works. */
  agent: AgentModel | null;
}

export type AppEnv = { Variables: { ctx: DomainContext; agent: AgentModel | null } };
export type App = OpenAPIHono<AppEnv>;

const STATUS: Record<ErrorKind, 400 | 404 | 409 | 422> = {
  invalid: 400,
  not_found: 404,
  conflict: 409,
  rejected: 422,
};

const body = (code: string, message: string, details: Record<string, unknown> = {}) => ({
  error: { code, message, details },
});

export const openApiInfo = {
  openapi: "3.1.0",
  info: {
    title: "Odyssey ordering API",
    version: "1.0.0",
    description:
      "Every request acts on the restaurant its bearer token belongs to. Amounts are integer cents. Times are UTC instants, except opening hours, which are local to the restaurant.",
  },
  security: [{ bearer: [] }],
};

/**
 * getDeps runs once per request, because a Worker cannot share a database
 * connection between requests. release is called after the response is ready.
 */
export function createApp(
  getDeps: (env: unknown) => { deps: Deps; release?: (() => Promise<void>) | undefined },
): App {
  const app = new OpenAPIHono<AppEnv>({
    defaultHook: (result) => {
      if (!result.success) throw invalidInput(result.error);
    },
  });

  app.onError((error, c) => {
    if (error instanceof DomainError) {
      return c.json(body(error.code, error.message, error.details), STATUS[error.kind]);
    }
    if (error instanceof HTTPException) {
      const code = { 400: "invalid_input", 401: "unauthorized", 413: "body_too_large" }[error.status as number];
      return c.json(body(code ?? "request_failed", error.message || "The request could not be handled."), error.status);
    }
    console.error("unexpected error", error);
    return c.json(body("internal_error", "Something went wrong. It is safe to retry."), 500);
  });
  app.notFound((c) => c.json(body("route_not_found", "No such route."), 404));

  app.openAPIRegistry.registerComponent("securitySchemes", "bearer", { type: "http", scheme: "bearer" });
  app.doc31("/openapi.json", openApiInfo);

  app.use("/v1/*", bodyLimit({ maxSize: 64 * 1024 }));
  app.use("/v1/*", async (c, next) => {
    const { deps, release } = getDeps(c.env);
    try {
      const identity = await authenticate(deps.db, c.req.header("authorization"));
      c.set("ctx", { db: deps.db, clock: deps.clock, ...identity });
      c.set("agent", deps.agent);
      await next();
    } finally {
      if (release) await release();
    }
  });

  registerRestaurantRoutes(app);
  registerOrderingRoutes(app);
  registerAssistantRoutes(app);
  return app;
}
