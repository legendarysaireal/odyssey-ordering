import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach } from "vitest";
import type { AgentModel } from "../../src/agent/run.ts";
import type { Db } from "../../src/db/client.ts";
import * as schema from "../../src/db/schema.ts";
import type { Context } from "../../src/domain/context.ts";
import { createApp, type App } from "../../src/http/app.ts";
import { ITHAKI, TOKENS } from "../../src/seed/data.ts";
import { seed } from "../../src/seed/seed.ts";
import { createTestDatabase } from "./database.ts";

/** Wednesday 20:00 in Athens, 19:00 in Berlin. Both seeded restaurants are open. */
export const OPEN_TIME = "2026-12-23T18:00:00Z";

export interface Reply {
  status: number;
  // Tests read many shapes; assertions check them.
  body: any;
}
export interface Client {
  get(path: string): Promise<Reply>;
  post(path: string, body?: unknown, headers?: Record<string, string>): Promise<Reply>;
  patch(path: string, body: unknown): Promise<Reply>;
}

/** The real app on a real database. Only the clock and the model are replaced. */
export function useApp() {
  const state = {} as {
    db: Db;
    app: App;
    agent: AgentModel | null;
    now: Date;
    close: () => Promise<void>;
  };

  beforeAll(async () => {
    const connection = await createTestDatabase();
    state.db = connection.db;
    state.close = connection.close;
    state.app = createApp(() => ({ deps: { db: state.db, clock, agent: state.agent } }));
  });
  beforeEach(async () => {
    state.now = new Date(OPEN_TIME);
    state.agent = null;
    await seed(state.db);
  });
  afterAll(() => state.close());

  const clock = { now: () => new Date(state.now) };

  function client(token: string | null): Client {
    const send = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
      const response = await state.app.request(path, {
        method,
        headers: {
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...headers,
        },
        ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
      });
      return { status: response.status, body: await response.json() };
    };
    return {
      get: (path) => send("GET", path),
      post: (path, body, headers) => send("POST", path, body, headers),
      patch: (path, body) => send("PATCH", path, body),
    };
  }

  return {
    get db() {
      return state.db;
    },
    get app() {
      return state.app;
    },
    client,
    anna: client(TOKENS.ithakiAnna),
    nikos: client(TOKENS.ithakiNikos),
    petra: client(TOKENS.penelope),
    setNow: (iso: string) => {
      state.now = new Date(iso);
    },
    advanceMinutes: (minutes: number) => {
      state.now = new Date(state.now.getTime() + minutes * 60_000);
    },
    useModel: (agent: AgentModel | null) => {
      state.agent = agent;
    },
    context: (restaurantId = ITHAKI): Context => ({ db: state.db, clock, restaurantId, actor: "test" }),

    /** Changes settings as an operator would, reading the version first. */
    async setSettings(changes: Record<string, unknown>, as: Client = client(TOKENS.ithakiAnna)) {
      const { body } = await as.get("/v1/settings");
      const reply = await as.patch("/v1/settings", { expectedVersion: body.version, changes });
      if (reply.status !== 200) throw new Error(JSON.stringify(reply.body));
      return reply.body;
    },

    /**
     * Forces a real race. Runs hold in an open transaction, starts the requests,
     * waits until that many are blocked in the database, then commits.
     */
    async race<T>(hold: (ctx: Context) => Promise<unknown>, blocked: number, start: () => Promise<T>): Promise<T> {
      let requests!: Promise<T>;
      await state.db.transaction(async (tx) => {
        await hold({ db: tx, clock, restaurantId: ITHAKI, actor: "holder" });
        requests = start();
        requests.catch(() => {});
        for (let attempt = 0; ; attempt++) {
          const { rows } = await state.db.execute<{ n: number }>(
            sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
          );
          if (rows[0]!.n >= blocked) break;
          if (attempt > 200) throw new Error(`only ${rows[0]!.n} of ${blocked} requests waited for the lock`);
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      });
      return requests;
    },

    /** Everything a tenant could observe or lose, for before-and-after comparisons. */
    async snapshot() {
      const rows: Record<string, unknown[]> = {};
      const tables = {
        settings: schema.restaurantSettings,
        windows: schema.openingWindows,
        settingsChanges: schema.settingsChanges,
        menu: schema.menuItems,
        customers: schema.customers,
        quotes: schema.quotes,
        orders: schema.orders,
        orderItems: schema.orderItems,
        orderEvents: schema.orderEvents,
      };
      for (const [name, table] of Object.entries(tables)) {
        rows[name] = (await state.db.select().from(table)).sort((a, b) =>
          JSON.stringify(a).localeCompare(JSON.stringify(b)),
        );
      }
      return rows;
    },
  };
}
