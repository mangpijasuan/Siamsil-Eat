import { describe, expect, it } from "vitest";
import { acceptDeadline, answeredAfterOpening, canAnswerInTime } from "../lib/acceptance";
import { isOpenNow, nextOpening } from "../lib/hours";
import { pickupSlots, type Store } from "../lib/storefront";

const TZ = "America/Chicago";
const daily = (...periods: [string, string][]) => [0, 1, 2, 3, 4, 5, 6].flatMap((weekday) => periods.map(([opens, closes]) => ({ weekday, opens, closes })));
const hours = { timeZone: TZ, periods: daily(["11:00", "21:00"]) };
const at = (iso: string) => new Date(iso);
const deadline = (now: string, pickup: string, h = hours) => acceptDeadline(at(now), at(pickup), h).toISOString();

// November 2026 is Central Standard Time (UTC-6). 2026-11-20 is a Friday.
describe("the time the kitchen has to accept", () => {
  it("is five minutes while the restaurant is open, even for a pickup days away", () => {
    expect(deadline("2026-11-20T18:00:00Z", "2026-11-20T18:30:00Z")).toBe("2026-11-20T18:05:00.000Z");
    expect(deadline("2026-11-20T18:00:00Z", "2026-11-22T18:30:00Z")).toBe("2026-11-20T18:05:00.000Z");
  });

  it("runs until 15 minutes after the next opening when the order arrives overnight", () => {
    // Friday 11 PM, for Saturday 12:30 PM: answered by Saturday 11:15 AM.
    expect(deadline("2026-11-21T05:00:00Z", "2026-11-21T18:30:00Z")).toBe("2026-11-21T17:15:00.000Z");
    // Early the same morning.
    expect(deadline("2026-11-20T14:00:00Z", "2026-11-20T18:30:00Z")).toBe("2026-11-20T17:15:00.000Z");
  });

  it("covers a pickup at the very minute of opening, and an order placed just before it", () => {
    expect(deadline("2026-11-20T14:00:00Z", "2026-11-20T17:00:00Z")).toBe("2026-11-20T17:15:00.000Z");
    expect(deadline("2026-11-20T16:58:00Z", "2026-11-20T17:30:00Z")).toBe("2026-11-20T17:15:00.000Z");
  });

  it("waits for dinner when the order arrives between lunch and dinner", () => {
    const split = { timeZone: TZ, periods: daily(["11:00", "14:00"], ["17:00", "21:00"]) };
    expect(deadline("2026-11-20T21:00:00Z", "2026-11-21T00:00:00Z", split)).toBe("2026-11-20T23:15:00.000Z");
  });

  it("skips days the restaurant does not open", () => {
    const noWeekend = { timeZone: TZ, periods: hours.periods.filter((p) => p.weekday >= 1 && p.weekday <= 5) };
    // Friday 11 PM for Monday: answered by Monday 11:15 AM.
    expect(deadline("2026-11-21T05:00:00Z", "2026-11-23T18:00:00Z", noWeekend)).toBe("2026-11-23T17:15:00.000Z");
  });

  it("waits for the next opening when the kitchen is about to close", () => {
    // 8:58 PM for tomorrow: five minutes would end after closing.
    expect(deadline("2026-11-21T02:58:00Z", "2026-11-21T18:00:00Z")).toBe("2026-11-21T17:15:00.000Z");
    expect(deadline("2026-11-21T02:50:00Z", "2026-11-21T18:00:00Z")).toBe("2026-11-21T02:55:00.000Z");
  });

  it("does not carry an order for tonight into tomorrow when its card clears after closing", () => {
    // Ordered before closing for 8:45 PM, card held at 9:05 PM.
    expect(deadline("2026-11-21T03:05:00Z", "2026-11-21T02:45:00Z")).toBe("2026-11-21T03:10:00.000Z");
  });

  it("keeps five minutes when the restaurant has no hours at all", () => {
    expect(deadline("2026-11-20T18:00:00Z", "2026-11-20T18:30:00Z", { timeZone: TZ, periods: [] })).toBe("2026-11-20T18:05:00.000Z");
  });

  it("treats midnight closing and a midnight opening as one open night", () => {
    const allDay = { timeZone: TZ, periods: daily(["00:00", "24:00"]) };
    expect(deadline("2026-11-21T05:58:00Z", "2026-11-21T18:00:00Z", allDay)).toBe("2026-11-21T06:03:00.000Z");
  });

  it("follows the clock change overnight", () => {
    // Clocks go forward on 2026-03-08 and back on 2026-11-01; 11:15 AM local either way.
    expect(deadline("2026-03-08T04:00:00Z", "2026-03-08T18:00:00Z")).toBe("2026-03-08T16:15:00.000Z");
    expect(deadline("2026-11-01T04:00:00Z", "2026-11-01T19:00:00Z")).toBe("2026-11-01T17:15:00.000Z");
  });
});

describe("the next opening", () => {
  it("finds the same weekday a week later, and nothing when there are no hours", () => {
    const fridays = [{ weekday: 5, opens: "11:00", closes: "21:00" }];
    expect(nextOpening(at("2026-11-20T18:00:00Z"), TZ, fridays)?.toISOString()).toBe("2026-11-27T17:00:00.000Z");
    expect(nextOpening(at("2026-11-20T18:00:00Z"), TZ, [])).toBeNull();
  });

  it("is a time the restaurant is really open when the clock skips the opening time", () => {
    const early = [{ weekday: 0, opens: "02:30", closes: "06:00" }];
    const opens = nextOpening(at("2026-03-08T04:00:00Z"), TZ, early)!;
    expect(isOpenNow(opens, TZ, early)).toBe(true);
  });
});

describe("telling people an order waits for opening", () => {
  const overnight = at("2026-11-21T17:15:00Z");
  it("names the opening only while the restaurant is closed", () => {
    expect(answeredAfterOpening(at("2026-11-21T05:00:00Z"), overnight, hours)?.toISOString()).toBe("2026-11-21T17:00:00.000Z");
    expect(answeredAfterOpening(at("2026-11-21T17:01:00Z"), overnight, hours)).toBeNull();
  });

  it("says nothing for an order that will be released before the opening", () => {
    expect(answeredAfterOpening(at("2026-11-21T03:06:00Z"), at("2026-11-21T03:10:00Z"), hours)).toBeNull();
    expect(answeredAfterOpening(at("2026-11-21T05:00:00Z"), null, hours)).toBeNull();
  });
});

describe("a card hold that could run out before anyone answers", () => {
  const store = (periods: Store["periods"]): Store => ({
    restaurant: {
      id: "test", name: "Test", slug: "test", timezone: TZ, taxRateBps: 0, status: "active",
      minPrepMinutes: 20, maxAdvanceDays: 14, acceptingOrders: true, defaultLocationId: null, branding: {},
    },
    periods, menu: [],
  });
  const fridays = [{ weekday: 5, opens: "11:00", closes: "21:00" }];

  it("means no pickup times are offered until the opening is close enough", () => {
    // Friday 10 PM: the next opening is more than six days away.
    expect(canAnswerInTime(at("2026-11-21T04:00:00Z"), { timeZone: TZ, periods: fridays })).toBe(false);
    expect(pickupSlots(store(fridays), at("2026-11-21T04:00:00Z"))).toEqual([]);
    // Sunday: five days away.
    expect(pickupSlots(store(fridays), at("2026-11-22T18:00:00Z")).length).toBeGreaterThan(0);
  });

  it("never affects a restaurant that is open or opens tomorrow", () => {
    expect(pickupSlots(store(fridays), at("2026-11-20T18:00:00Z")).length).toBeGreaterThan(0);
    expect(pickupSlots(store(hours.periods), at("2026-11-21T05:00:00Z")).length).toBeGreaterThan(0);
  });
});
