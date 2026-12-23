import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { createDb } from "../../src/db/client.ts";

const base = new URL(
  process.env.TEST_DATABASE_URL ?? "postgres://odyssey:odyssey@localhost:5433/odyssey_test",
);
const baseName = base.pathname.slice(1);
if (!/_test$/.test(baseName)) {
  throw new Error(`Tests delete all data. The test database name must end in _test, not "${baseName}".`);
}

/** Creates an empty, migrated database for this test worker, replacing any earlier one. */
export async function createTestDatabase(suffix = process.env.VITEST_POOL_ID ?? "1") {
  const name = `${baseName}_${suffix}`;
  const adminUrl = new URL(base);
  adminUrl.pathname = "/postgres";
  const admin = new pg.Client({ connectionString: adminUrl.href });
  await admin.connect();
  await admin.query(`drop database if exists "${name}" with (force)`);
  await admin.query(`create database "${name}"`);
  await admin.end();

  const url = new URL(base);
  url.pathname = `/${name}`;
  // Enough connections for the parallel tests to really run in parallel.
  const connection = createDb(url.href, 20);
  await migrate(connection.db, {
    migrationsFolder: fileURLToPath(new URL("../../drizzle", import.meta.url)),
  });
  return { ...connection, url: url.href };
}
