import { createModel } from "./agent/model.ts";
import { createDb } from "./db/client.ts";
import { shiftedClock, systemClock, type Clock } from "./domain/clock.ts";
import { createApp } from "./http/app.ts";

interface Env {
  HYPERDRIVE: { connectionString: string };
  GOOGLE_GENERATIVE_AI_API_KEY?: string;
  AGENT_MODEL?: string;
  /** Local review only: an ISO instant to start the clock from. */
  CLOCK_OVERRIDE?: string;
}

let clock: Clock | undefined;

function clockFor(env: Env): Clock {
  if (!env.CLOCK_OVERRIDE) return systemClock;
  const start = new Date(env.CLOCK_OVERRIDE);
  if (Number.isNaN(start.getTime())) throw new Error("CLOCK_OVERRIDE must be an ISO date and time");
  return shiftedClock(start);
}

export default createApp((raw) => {
  const env = raw as Env;
  const { db, close } = createDb(env.HYPERDRIVE.connectionString);
  clock ??= clockFor(env);
  return { deps: { db, clock, agent: createModel(env) }, release: close };
});
