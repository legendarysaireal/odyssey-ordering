export const money = (cents: number) => `€${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;

/** Text such as "3.50" to cents, without floats. Null if it is not a plain amount. */
export function toCents(text: string): number | null {
  const match = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(text.trim());
  return match ? Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0")) : null;
}

export const time = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
