/**
 * How long ago something was, for lists. Days are those of the reader's own calendar, so this text differs between server
 * and browser: use it only for what the browser loaded. `TimeAgo` (components/account) shows it with the exact time.
 */
import { formatDate, pluralise } from '@/lib/format';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** From here on, a date says more than a number of weeks. */
const MAX_WEEKS = 8;

/** `just now`, `5 minutes ago`, `2 hours ago`, `yesterday`, `6 days ago`, `3 weeks ago`, then `23 Oct 2026`. */
export function relativeTime(iso: string, now: number): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return iso;
  // The clocks of a server and a browser differ a little; nothing in a list is from the future.
  const elapsed = now - then;
  if (elapsed < MINUTE) return 'just now';
  if (elapsed < HOUR) return `${pluralise(Math.floor(elapsed / MINUTE), 'minute')} ago`;
  if (elapsed < DAY) return `${pluralise(Math.floor(elapsed / HOUR), 'hour')} ago`;
  return daysAgo(iso, now);
}

/** The same without hours and minutes: `today`, `yesterday`, `6 days ago`. */
export function relativeDay(iso: string, now: number): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return iso;
  return calendarDays(then, now) <= 0 ? 'today' : daysAgo(iso, now);
}

function daysAgo(iso: string, now: number): string {
  // A day and more ago is never today, also when the clocks were put back in between.
  const days = Math.max(1, calendarDays(Date.parse(iso), now));
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  const weeks = Math.floor(days / 7);
  return weeks <= MAX_WEEKS ? `${pluralise(weeks, 'week')} ago` : formatDate(iso);
}

/** `12 months`, for a time that the server gives in days. */
export function daysAsMonths(days: number): string {
  return pluralise(Math.round((days * 12) / 365), 'month');
}

/** Midnights between two moments. */
function calendarDays(then: number, now: number): number {
  const day = (time: number) => {
    const date = new Date(time);
    return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY;
  };
  return day(now) - day(then);
}
