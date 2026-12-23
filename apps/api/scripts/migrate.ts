import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createDb } from "../src/db/client.ts";
import { databaseUrl } from "./env.ts";

const { db, close } = createDb(databaseUrl, 1);
await migrate(db, { migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)) });
await close();
console.log("Migrations applied.");
