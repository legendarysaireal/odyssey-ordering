/** Every amount is an integer number of cents. Nothing here uses floats. */
export type Cents = number;

const AMOUNT = /^(\d{1,7})(?:\.(\d{1,2}))?$/;

/** Parses "20", "3.5" or "3.50". Returns null for anything ambiguous. */
export function parseAmount(text: string): Cents | null {
  const match = AMOUNT.exec(text);
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
}

export function formatAmount(cents: Cents, currency = "EUR"): string {
  const symbol = currency === "EUR" ? "€" : `${currency} `;
  return `${symbol}${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}
