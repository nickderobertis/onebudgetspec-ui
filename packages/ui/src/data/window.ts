import type { Window } from "./types";

/** The days a window covers when nothing says otherwise, as onebudgetspec's own default. */
export const DEFAULT_WINDOW_DAYS = 7;

const DAY = 24 * 60 * 60 * 1000;

/** The window `since` to `until` names: by default the last {@link DEFAULT_WINDOW_DAYS} days up
 * to now, and a bare date read as that day's midnight UTC, as the command line reads it. */
export function windowOf(
  q: { since?: string | undefined; until?: string | undefined },
  now = Date.now(),
): Window {
  const until = q.until ? instant(q.until) : now;
  const since = q.since ? instant(q.since) : until - DEFAULT_WINDOW_DAYS * DAY;
  return { since: rfc3339(since), until: rfc3339(until) };
}

/** The last `days` days up to `now`, as a window. */
export function lastDays(days: number, now = Date.now()): Window {
  return { since: rfc3339(now - days * DAY), until: rfc3339(now) };
}

function instant(text: string): number {
  const time = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(text) ? `${text}T00:00:00Z` : text);
  if (Number.isNaN(time)) throw new RangeError(`"${text}" is no date or time`);
  return time;
}

/** `time` as RFC 3339 in UTC to the second, as onebudgetspec writes it. */
export function rfc3339(time: number): string {
  return new Date(Math.floor(time / 1000) * 1000).toISOString().replace(".000Z", "Z");
}
