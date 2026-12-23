import { createGoogleGenerativeAI } from "@ai-sdk/google";
import type { AgentModel } from "./run.ts";

export const DEFAULT_MODEL = "gemini-3.5-flash-lite";

/** The only file that knows the provider. Swap it to use another one. */
export function createModel(env: {
  GOOGLE_GENERATIVE_AI_API_KEY?: string | undefined;
  AGENT_MODEL?: string | undefined;
}): AgentModel | null {
  const apiKey = env.GOOGLE_GENERATIVE_AI_API_KEY;
  if (!apiKey) return null;
  const name = env.AGENT_MODEL || DEFAULT_MODEL;
  return { name, model: createGoogleGenerativeAI({ apiKey })(name) };
}
