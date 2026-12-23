import { and, asc, eq } from "drizzle-orm";
import type { z } from "zod";
import type { Executor } from "../db/client.ts";
import { customers } from "../db/schema.ts";
import type { Context } from "./context.ts";
import { notFound } from "./errors.ts";
import { customerCreateSchema, parseInput } from "./schemas.ts";

export type Customer = typeof customers.$inferSelect;

export const listCustomers = (ctx: Context): Promise<Customer[]> =>
  ctx.db
    .select()
    .from(customers)
    .where(eq(customers.restaurantId, ctx.restaurantId))
    .orderBy(asc(customers.name), asc(customers.id));

export async function loadCustomer(db: Executor, restaurantId: string, id: string): Promise<Customer> {
  const [customer] = await db
    .select()
    .from(customers)
    .where(and(eq(customers.restaurantId, restaurantId), eq(customers.id, id)));
  if (!customer) throw notFound("customer");
  return customer;
}

export async function createCustomer(
  ctx: Context,
  input: z.input<typeof customerCreateSchema>,
): Promise<Customer> {
  const values = parseInput(customerCreateSchema, input);
  const [customer] = await ctx.db
    .insert(customers)
    .values({ ...values, id: crypto.randomUUID(), restaurantId: ctx.restaurantId, createdAt: ctx.clock.now() })
    .returning();
  return customer!;
}
