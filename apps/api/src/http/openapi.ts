import type { z } from "@hono/zod-openapi";
import { ErrorResponse } from "./schemas.ts";

const DESCRIPTIONS = {
  400: "Malformed or invalid input",
  401: "Missing or unknown bearer token",
  404: "Not found in this restaurant",
  409: "Conflicts with the current state",
  422: "Refused by a business rule",
  503: "No language model is configured",
} as const;

export const json = <S extends z.ZodType>(schema: S, description: string) => ({
  description,
  content: { "application/json": { schema } },
});

export const jsonBody = <S extends z.ZodType>(schema: S) => ({
  required: true,
  content: { "application/json": { schema } },
});

/** 400 and 401 can happen anywhere; the rest are named by each route. */
export function errors(...statuses: (keyof typeof DESCRIPTIONS)[]) {
  return Object.fromEntries(
    [400, 401, ...statuses].map((s) => [s, json(ErrorResponse, DESCRIPTIONS[s as keyof typeof DESCRIPTIONS])]),
  ) as Record<never, never>;
}
