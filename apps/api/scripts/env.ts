import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Secrets for the Worker and the scripts live in one ignored file. */
const secrets = fileURLToPath(new URL("../.dev.vars", import.meta.url));
if (existsSync(secrets)) process.loadEnvFile(secrets);

export const databaseUrl =
  process.env.DATABASE_URL ?? "postgres://odyssey:odyssey@localhost:5433/odyssey";
