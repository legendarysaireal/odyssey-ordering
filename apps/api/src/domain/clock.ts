export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };

/**
 * Starts at the given instant and then runs at normal speed. For local review
 * outside opening hours only. The start is read on first use because Workers
 * do not expose the real time while a module is loading.
 */
export function shiftedClock(start: Date): Clock {
  let offset: number | undefined;
  return {
    now() {
      offset ??= start.getTime() - Date.now();
      return new Date(Date.now() + offset);
    },
  };
}
