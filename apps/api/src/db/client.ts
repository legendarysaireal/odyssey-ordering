import { drizzle, type NodePgDatabase, type NodePgQueryResultHKT } from "drizzle-orm/node-postgres";
import type { PgDatabase } from "drizzle-orm/pg-core";
import pg from "pg";
import * as schema from "./schema.ts";

export type Db = NodePgDatabase<typeof schema>;
/** Anything a query can run on: the pool or an open transaction. */
export type Executor = PgDatabase<NodePgQueryResultHKT, typeof schema>;

export function createDb(connectionString: string, max = 5): { db: Db; close: () => Promise<void> } {
  const pool = new pg.Pool({ connectionString, max });
  // Without a listener, an idle connection dropped by the server would crash the process.
  pool.on("error", (error) => console.error("idle database connection failed", error.message));
  return { db: drizzle(pool, { schema }), close: () => pool.end() };
}
