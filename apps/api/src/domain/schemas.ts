import { createSelectSchema } from "drizzle-zod";
import { z } from "zod";
import {
  customers,
  menuItems,
  orderAction,
  orders,
  quotes,
  restaurantSettings,
} from "../db/schema.ts";
import { isValidTimezone, toMinutes, WEEKDAYS } from "./hours.ts";
import { DomainError } from "./errors.ts";

/**
 * Input rules, derived from the Drizzle tables. The domain functions parse with
 * these themselves, so a caller cannot skip validation. Objects are strict:
 * a client that sends a price or a status gets an error, not silence.
 */

/** Free text. PostgreSQL cannot store NUL characters or broken Unicode, so refuse them here. */
export const freeText = (max: number, min = 0) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((text) => !text.includes("\0") && text.isWellFormed(), "Must be valid text without NUL characters.");
const cents = (max: number) => z.number().int().min(0).max(max);
const version = z.number().int().min(1).max(2_147_483_647);

const settingsColumns = createSelectSchema(restaurantSettings, {
  timezone: () =>
    z.string().max(64).refine(isValidTimezone, "Must be an IANA timezone such as Europe/Berlin."),
  preparationMinutes: () => z.number().int().min(0).max(1440),
  pickupMinimumCents: () => cents(1_000_000),
  deliveryMinimumCents: () => cents(1_000_000),
  deliveryFeeCents: () => cents(1_000_000),
}).omit({ restaurantId: true, version: true, updatedAt: true });

export const openingWindowSchema = z
  .strictObject({
    opens: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Must be HH:mm from 00:00 to 23:59."),
    closes: z.string().regex(/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/, "Must be HH:mm from 00:00 to 24:00."),
  })
  .refine((w) => toMinutes(w.opens) !== toMinutes(w.closes), {
    message: "Opening and closing time must differ. Open all day is 00:00 to 24:00.",
  });

const weekdayShape = Object.fromEntries(
  WEEKDAYS.map((day) => [day, openingWindowSchema.nullable()]),
) as Record<(typeof WEEKDAYS)[number], z.ZodNullable<typeof openingWindowSchema>>;
export const weeklyHoursSchema = z.strictObject(weekdayShape);

export const settingsValuesSchema = z.strictObject({
  ...settingsColumns.shape,
  weeklyHours: weeklyHoursSchema,
});

/** Leaving a field out keeps it. Hours merge by day; null closes that day. */
export const settingsPatchSchema = settingsValuesSchema
  .extend({ weeklyHours: weeklyHoursSchema.partial() })
  .partial()
  .refine((patch) => Object.values(patch).some((v) => v !== undefined), "Name at least one setting to change.");
export type SettingsPatch = z.infer<typeof settingsPatchSchema>;

export const expectedVersionSchema = version;

const menuInput = createSelectSchema(menuItems, {
  name: () => freeText(120, 1),
  description: () => freeText(1000),
  priceCents: () => cents(100_000),
}).pick({ name: true, description: true, priceCents: true, available: true });

export const menuItemCreateSchema = z.strictObject({
  ...menuInput.shape,
  description: menuInput.shape.description.default(""),
  available: menuInput.shape.available.default(true),
});
export const menuItemPatchSchema = z
  .strictObject({ ...menuInput.partial().shape, expectedVersion: version })
  .refine(
    ({ expectedVersion: _, ...changes }) => Object.values(changes).some((v) => v !== undefined),
    "Name at least one field to change.",
  );

const customerInput = createSelectSchema(customers, {
  name: () => freeText(120, 1),
  phone: () => freeText(40, 3),
  note: () => freeText(500),
}).pick({ name: true, phone: true, note: true });
export const customerCreateSchema = z.strictObject({
  name: customerInput.shape.name,
  phone: customerInput.shape.phone.default(null),
  note: customerInput.shape.note.default(""),
});

export const cartLineSchema = z.strictObject({
  menuItemId: z.uuid(),
  quantity: z.number().int().min(1).max(99),
});
export const cartSchema = z.array(cartLineSchema).min(1).max(50);

export const quoteCreateSchema = z.strictObject({
  customerId: z.uuid(),
  fulfillmentType: createSelectSchema(quotes).shape.fulfillmentType,
  items: cartSchema,
});

const orderColumns = createSelectSchema(orders, { note: () => freeText(500) });
export const orderSubmitSchema = z.strictObject({
  quoteId: z.uuid(),
  note: orderColumns.shape.note.default(""),
});
export const orderStatusSchema = orderColumns.shape.status;
export const orderActionSchema = z.enum(orderAction.enumValues);
export const orderActionInputSchema = z.strictObject({
  action: orderActionSchema,
  expectedVersion: version,
  reason: freeText(500, 1).optional(),
});

export const idempotencyKeySchema = z.string().trim().min(1).max(200);

/** Parses or throws the domain's own error, so every caller reports it the same way. */
export function parseInput<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  throw invalidInput(result.error);
}

export function invalidInput(error: { issues: readonly { path: PropertyKey[]; message: string }[] }): DomainError {
  const issues = error.issues.map((i) => ({ path: i.path.map(String).join("."), message: i.message }));
  const summary = issues.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)).join("; ");
  return new DomainError("invalid", "invalid_input", summary, { issues });
}
