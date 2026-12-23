import { describe, expect, it } from "vitest";
import { isOpenAt, isValidTimezone, WEEKDAYS, type OpeningWindow, type Weekday, type WeeklyHours } from "../../src/domain/hours.ts";
import { settingsPatchSchema } from "../../src/domain/schemas.ts";

const BERLIN = "Europe/Berlin";
const hours = (open: Partial<Record<Weekday, [string, string]>>): WeeklyHours =>
  Object.fromEntries(
    WEEKDAYS.map((day) => {
      const w = open[day];
      return [day, w ? ({ opens: w[0], closes: w[1] } satisfies OpeningWindow) : null];
    }),
  ) as WeeklyHours;
const open = (h: WeeklyHours, iso: string, zone = BERLIN) => isOpenAt(h, zone, new Date(iso));

describe("opening hours", () => {
  // 2026-12-25 is a Friday. Berlin is UTC+1 in winter.
  const lateFriday = hours({ friday: ["18:00", "02:00"] });

  it.each([
    ["Friday 17:59", "2026-12-25T16:59:59Z", false],
    ["Friday 18:00, the opening minute", "2026-12-25T17:00:00Z", true],
    ["Friday 23:59", "2026-12-25T22:59:00Z", true],
    ["Saturday 00:00", "2026-12-25T23:00:00Z", true],
    ["Saturday 01:59:59", "2026-12-26T00:59:59Z", true],
    ["Saturday 02:00, the closing minute", "2026-12-26T01:00:00Z", false],
    ["Friday 01:30, before Friday's window", "2026-12-25T00:30:00Z", false],
  ])("window crossing midnight: %s", (_, iso, expected) => {
    expect(open(lateFriday, iso)).toBe(expected);
  });

  it("carries Sunday's window into Monday", () => {
    const h = hours({ sunday: ["20:00", "03:00"] });
    expect(open(h, "2026-12-28T01:30:00Z")).toBe(true); // Monday 02:30
    expect(open(h, "2026-12-28T02:00:00Z")).toBe(false); // Monday 03:00
  });

  it("is open when either overlapping window covers the time", () => {
    const h = hours({ friday: ["18:00", "02:00"], saturday: ["01:00", "05:00"] });
    expect(open(h, "2026-12-26T00:30:00Z")).toBe(true); // both
    expect(open(h, "2026-12-26T02:00:00Z")).toBe(true); // Saturday's only
  });

  it("supports a whole day and closing at midnight", () => {
    const allDay = hours({ friday: ["00:00", "24:00"] });
    expect(open(allDay, "2026-12-24T23:00:00Z")).toBe(true); // Friday 00:00
    expect(open(allDay, "2026-12-25T22:59:59Z")).toBe(true); // Friday 23:59
    expect(open(allDay, "2026-12-25T23:00:00Z")).toBe(false); // Saturday 00:00
    for (const closes of ["24:00", "00:00"]) {
      const evening = hours({ friday: ["18:00", closes] });
      expect(open(evening, "2026-12-25T22:59:00Z")).toBe(true);
      expect(open(evening, "2026-12-25T23:00:00Z")).toBe(false);
    }
  });

  it("uses the restaurant's weekday, not UTC's", () => {
    const h = hours({ saturday: ["09:00", "12:00"] });
    // Friday evening in UTC is Saturday morning in Auckland.
    expect(open(h, "2026-12-25T21:00:00Z", "Pacific/Auckland")).toBe(true);
    expect(open(h, "2026-12-25T21:00:00Z", "UTC")).toBe(false);
  });

  it("treats both passes through the repeated autumn hour as open", () => {
    const h = hours({ sunday: ["02:15", "02:45"] });
    expect(open(h, "2026-10-25T00:30:00Z")).toBe(true); // 02:30 summer time
    expect(open(h, "2026-10-25T01:30:00Z")).toBe(true); // 02:30 winter time
    expect(open(h, "2026-10-25T01:00:00Z")).toBe(false); // 02:00 winter time
  });

  it("never sees the skipped spring hour", () => {
    const h = hours({ sunday: ["02:00", "03:00"] });
    expect(open(h, "2026-03-29T00:59:59Z")).toBe(false); // 01:59:59
    expect(open(h, "2026-03-29T01:00:00Z")).toBe(false); // clocks jump to 03:00
  });

  it("follows daylight saving within one timezone", () => {
    const h = hours({ monday: ["10:00", "11:00"] });
    expect(open(h, "2026-07-06T08:30:00Z")).toBe(true); // UTC+2
    expect(open(h, "2026-12-07T08:30:00Z")).toBe(false); // UTC+1, so 09:30
  });
});

describe("settings validation", () => {
  it.each(["Europe/Berlin", "America/Argentina/Buenos_Aires", "UTC"])("accepts timezone %s", (zone) => {
    expect(isValidTimezone(zone)).toBe(true);
  });
  it.each(["Europe/Berlinn", "+02:00", "", "Mars/Base"])("refuses timezone %j", (zone) => {
    expect(isValidTimezone(zone)).toBe(false);
  });

  it.each([
    ["empty patch", {}],
    ["unknown field", { currency: "USD" }],
    ["version smuggled in", { version: 9 }],
    ["null value", { deliveryFeeCents: null }],
    ["negative money", { deliveryFeeCents: -1 }],
    ["fractional cents", { deliveryFeeCents: 3.5 }],
    ["text number", { deliveryFeeCents: "350" }],
    ["too long preparation", { preparationMinutes: 1441 }],
    ["equal opening and closing", { weeklyHours: { monday: { opens: "10:00", closes: "10:00" } } }],
    ["opening at 24:00", { weeklyHours: { monday: { opens: "24:00", closes: "10:00" } } }],
    ["impossible time", { weeklyHours: { monday: { opens: "10:60", closes: "12:00" } } }],
    ["unknown weekday", { weeklyHours: { funday: null } }],
  ])("refuses %s", (_, patch) => {
    expect(settingsPatchSchema.safeParse(patch).success).toBe(false);
  });
});
