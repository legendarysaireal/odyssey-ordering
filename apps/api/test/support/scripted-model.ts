import { MockLanguageModelV4 } from "ai/test";
import type { AgentModel } from "../../src/agent/run.ts";

type Step = string | { tool: string; input: unknown }[] | Error;

/**
 * A model that follows a script: text ends the turn, a list calls tools, and an
 * error fails the request. The last step repeats if the loop keeps asking.
 */
export function scripted(...steps: Step[]) {
  let call = 0;
  const model = new MockLanguageModelV4({
    doGenerate: async () => {
      const step = steps[Math.min(call++, steps.length - 1)]!;
      if (step instanceof Error) throw step;
      const base = {
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 1, text: 1, reasoning: undefined },
        },
        warnings: [],
      };
      if (typeof step === "string") {
        return { ...base, content: [{ type: "text", text: step }], finishReason: { unified: "stop", raw: undefined } };
      }
      return {
        ...base,
        content: step.map((t, i) => ({
          type: "tool-call" as const,
          toolCallId: `call-${call}-${i}`,
          toolName: t.tool,
          input: JSON.stringify(t.input),
        })),
        finishReason: { unified: "tool-calls", raw: undefined },
      };
    },
  });
  const agent: AgentModel = { name: "scripted", model };
  return { agent, calls: () => model.doGenerateCalls };
}
