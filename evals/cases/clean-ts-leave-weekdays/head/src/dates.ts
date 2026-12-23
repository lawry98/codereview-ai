const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Parses a calendar date such as "2025-03-14" to midnight UTC; throws a RangeError for anything else. */
export function parseIsoDate(value: string): Date {
  const match = ISO_DATE.exec(value);
  if (!match) throw new RangeError(`Expected a date as YYYY-MM-DD, got "${value}"`);
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new RangeError(`"${value}" is not a valid calendar date`);
  }
  return date;
}

export function formatIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Number of weekdays (Monday to Friday) from `firstDay` to `lastDay`, both days included: leave taken from a Monday
 * to the Friday of the same week is 5 days.
 */
export function countWeekdays(firstDay: string, lastDay: string): number {
  const start = parseIsoDate(firstDay).getTime();
  const end = parseIsoDate(lastDay).getTime();
  if (end < start) throw new RangeError(`${lastDay} is before ${firstDay}`);

  let weekdays = 0;
  for (let time = start; time <= end; time += DAY_MS) {
    const weekday = new Date(time).getUTCDay();
    if (weekday !== 0 && weekday !== 6) weekdays += 1;
  }
  return weekdays;
}
