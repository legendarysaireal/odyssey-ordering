import { createDb } from "../src/db/client.ts";
import { TOKENS } from "../src/seed/data.ts";
import { seed } from "../src/seed/seed.ts";
import { databaseUrl } from "./env.ts";

// Seeding replaces all data, so it must never reach a shared database by accident.
const { hostname } = new URL(databaseUrl);
if (!["localhost", "127.0.0.1", "[::1]"].includes(hostname) && process.env.ALLOW_REMOTE_SEED !== "yes") {
  throw new Error(`Seeding deletes all data. Refusing for host ${hostname}; set ALLOW_REMOTE_SEED=yes to override.`);
}
const { db, close } = createDb(databaseUrl, 1);
await seed(db);
await close();
console.log(`Demo data loaded. Tokens: ${Object.values(TOKENS).join(", ")}`);
