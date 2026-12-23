/** What a value looks like after JSON: dates become ISO strings. */
export type Wire<T> = T extends Date
  ? string
  : T extends (infer U)[]
    ? Wire<U>[]
    : T extends object
      ? { [K in keyof T]: Wire<T[K]> }
      : T;

/** Types only. JSON serialization turns the dates into strings when the response is written. */
export const wire = <T>(value: T): Wire<T> => value as Wire<T>;

export function omitTenant<T extends { restaurantId: string }>(row: T): Omit<T, "restaurantId"> {
  const { restaurantId: _, ...rest } = row;
  return rest;
}
