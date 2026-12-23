export const WEEKDAYS = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/** Local wall-clock times. closes may be "24:00", or earlier than opens to cross midnight. */
export interface OpeningWindow {
  opens: string;
  closes: string;
}
export type WeeklyHours = Record<Weekday, OpeningWindow | null>;

const MINUTES_PER_DAY = 24 * 60;

export function toMinutes(time: string): number {
  const [hours, minutes] = time.split(":");
  return Number(hours) * 60 + Number(minutes);
}

export function fromMinutes(total: number): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
}

/** Accepts IANA names only. Intl alone would also accept offsets such as "+02:00". */
export function isValidTimezone(name: string): boolean {
  if (!/^[A-Za-z]/.test(name)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

export interface LocalTime {
  weekday: Weekday;
  minute: number;
}

export function toLocalTime(instant: Date, timezone: string): LocalTime {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    weekday: "long",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return {
    weekday: part("weekday").toLowerCase() as Weekday,
    minute: Number(part("hour")) * 60 + Number(part("minute")),
  };
}

/**
 * Windows include their opening minute and exclude their closing minute.
 *
 * Only instant-to-local conversion happens here. Going the other way would have
 * to resolve local times that daylight saving repeats or skips.
 */
export function isOpenAt(hours: WeeklyHours, timezone: string, instant: Date): boolean {
  const { weekday, minute } = toLocalTime(instant, timezone);
  const yesterday = WEEKDAYS[(WEEKDAYS.indexOf(weekday) + 6) % 7]!;
  return covers(hours[weekday], minute) || covers(hours[yesterday], minute + MINUTES_PER_DAY);
}

/** minute counts from the start of the day the window belongs to. */
function covers(window: OpeningWindow | null, minute: number): boolean {
  if (!window) return false;
  const opens = toMinutes(window.opens);
  let closes = toMinutes(window.closes);
  if (closes < opens) closes += MINUTES_PER_DAY;
  return minute >= opens && minute < closes;
}
