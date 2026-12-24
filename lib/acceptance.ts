// How long a restaurant has to accept a paid order. No database or server code here: the kitchen screen uses it too.

import { isOpenNow, nextOpening, type HoursPeriod } from "./hours";

/** While the restaurant is open, the kitchen has this long to accept before the card hold is released. */
export const ACCEPT_WINDOW_MINUTES = 5;
/** An order that arrives while the restaurant is closed waits until this long after the next opening. */
export const OPENING_GRACE_MINUTES = 15;
/** Card networks drop a hold after about 7 days. An order that could not be answered within 6 is not taken at all. */
export const MAX_WAIT_DAYS = 6;

export type OpeningHours = { timeZone: string; periods: HoursPeriod[] };

const after = (from: Date, minutes: number) => new Date(from.getTime() + minutes * 60_000);

/**
 * When an order whose card was just held must be answered. Five minutes if the kitchen is there for all of them; otherwise
 * (closed, or closing within those minutes) 15 minutes after the next opening. A pickup due before that opening is never kept
 * waiting for it: the guest wanted food today, so the hold is not carried into tomorrow.
 */
export function acceptDeadline(now: Date, pickupAt: Date, { timeZone, periods }: OpeningHours): Date {
  const soon = after(now, ACCEPT_WINDOW_MINUTES);
  if (isOpenNow(now, timeZone, periods) && isOpenNow(soon, timeZone, periods)) return soon;
  const opens = nextOpening(now, timeZone, periods);
  return opens && pickupAt >= opens ? after(opens, OPENING_GRACE_MINUTES) : soon;
}

/** The opening a waiting order will be answered after, or null if the restaurant is open or the order is due sooner. */
export function answeredAfterOpening(now: Date, deadline: Date | null, { timeZone, periods }: OpeningHours): Date | null {
  if (!deadline || isOpenNow(now, timeZone, periods)) return null;
  const opens = nextOpening(now, timeZone, periods);
  return opens && opens < deadline ? opens : null;
}

/** False when the restaurant stays closed for so long that a card hold could run out before anyone can accept. */
export function canAnswerInTime(now: Date, { timeZone, periods }: OpeningHours): boolean {
  if (isOpenNow(now, timeZone, periods)) return true;
  const opens = nextOpening(now, timeZone, periods);
  return !!opens && after(opens, OPENING_GRACE_MINUTES) <= after(now, MAX_WAIT_DAYS * 24 * 60);
}
