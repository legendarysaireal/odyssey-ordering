import { spawn } from "node:child_process";
import { CUSTOMERS, MENU, TOKENS } from "../src/seed/data.ts";
import { seed } from "../src/seed/seed.ts";
import { createTestDatabase } from "../test/support/database.ts";

/**
 * The other tests run the app in Node. This one places an order through the real
 * Workers runtime, to catch anything that only works in Node.
 */
const PORT = 8799;
const { db, close, url } = await createTestDatabase("worker");
await seed(db);

const worker = spawn(
  "wrangler",
  ["dev", "--port", String(PORT), "--inspector-port", "0", "--var", "CLOCK_OVERRIDE:2026-12-23T18:00:00Z"],
  {
    detached: true,
    env: { ...process.env, CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE: url, CI: "1" },
  },
);
let log = "";
worker.stdout.on("data", (chunk) => (log += chunk));
worker.stderr.on("data", (chunk) => (log += chunk));

async function call(method: string, path: string, body?: unknown, headers = {}) {
  const response = await fetch(`http://127.0.0.1:${PORT}${path}`, {
    method,
    headers: { authorization: `Bearer ${TOKENS.ithakiAnna}`, "content-type": "application/json", ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, body: (await response.json()) as any };
}
function check(condition: boolean, what: string) {
  if (!condition) throw new Error(`Failed: ${what}`);
  console.log(`ok  ${what}`);
}

try {
  for (let attempt = 0; ; attempt++) {
    if (await fetch(`http://127.0.0.1:${PORT}/openapi.json`).then((r) => r.ok, () => false)) break;
    if (attempt > 120) throw new Error("the Worker did not start");
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const settings = await call("GET", "/v1/settings");
  check(settings.body.timezone === "Europe/Athens", "reads settings from Postgres");
  const quote = await call("POST", "/v1/quotes", {
    customerId: CUSTOMERS.maria,
    fulfillmentType: "delivery",
    items: [{ menuItemId: MENU.moussaka, quantity: 2 }],
  });
  check(quote.status === 201 && quote.body.totalCents === 2750, "prices a quote with timezone rules");
  const submit = () => call("POST", "/v1/orders", { quoteId: quote.body.id }, { "idempotency-key": "smoke" });
  const replies = await Promise.all([submit(), submit(), submit()]);
  check(new Set(replies.map((r) => r.body.id)).size === 1, "creates one order from parallel retries");
  check((await call("GET", "/v1/orders/not-a-uuid")).status === 400, "maps errors to status codes");
} catch (error) {
  console.error(log);
  console.error(error);
  process.exitCode = 1;
} finally {
  // Wrangler starts child processes, so stop the whole group.
  if (worker.pid) process.kill(-worker.pid, "SIGTERM");
  await close();
}
process.exit();
