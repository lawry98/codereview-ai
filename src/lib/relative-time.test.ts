import { afterEach, describe, expect, it, vi } from 'vitest';

import { daysAsMonths, relativeDay, relativeTime } from './relative-time';

/** 29 December 2026, 10:30 on the reader's clock. */
const NOW = new Date(2026, 11, 29, 10, 30).getTime();
const at = (...parts: [number, number, number, number?, number?, number?]) => new Date(...parts).toISOString();
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('relativeTime', () => {
  it.each([
    [ago(0), 'just now'],
    [ago(59_999), 'just now'],
    [ago(-5 * MINUTE), 'just now'],
    [ago(MINUTE), '1 minute ago'],
    [ago(5.9 * MINUTE), '5 minutes ago'],
    [ago(59.9 * MINUTE), '59 minutes ago'],
    [ago(HOUR), '1 hour ago'],
    [ago(23.9 * HOUR), '23 hours ago'],
    [at(2026, 11, 28, 10, 30), 'yesterday'],
    [at(2026, 11, 28, 0, 0), 'yesterday'],
    // 35 hours ago, but two midnights lie in between.
    [at(2026, 11, 27, 23, 30), '2 days ago'],
    [at(2026, 11, 23, 12, 0), '6 days ago'],
    [at(2026, 11, 22, 12, 0), '1 week ago'],
    [at(2026, 11, 8, 12, 0), '3 weeks ago'],
    [at(2026, 10, 3, 12, 0), '8 weeks ago'],
    [at(2026, 9, 27, 12, 0), '27 Oct 2026'],
    [at(2025, 11, 29, 12, 0), '29 Dec 2025'],
  ])('%s is "%s"', (iso, text) => {
    expect(relativeTime(iso, NOW)).toBe(text);
  });

  it('gives an unreadable date back', () => {
    expect(relativeTime('soon', NOW)).toBe('soon');
    expect(relativeDay('soon', NOW)).toBe('soon');
  });

  it('counts the days of the reader, not those of UTC', () => {
    const then = '2026-12-28T06:00:00.000Z';
    const now = Date.parse('2026-12-29T09:00:00.000Z');
    vi.stubEnv('TZ', 'UTC');
    expect(relativeTime(then, now)).toBe('yesterday');
    // There it was still the 27th.
    vi.stubEnv('TZ', 'America/Los_Angeles');
    expect(relativeTime(then, now)).toBe('2 days ago');
  });
});

it('never says that something a day ago was today, also when the clocks were put back', () => {
  // In Berlin, 25 October 2026 has 25 hours.
  vi.stubEnv('TZ', 'Europe/Berlin');
  const then = '2026-10-24T22:10:00.000Z';
  const now = Date.parse('2026-10-25T22:20:00.000Z');
  expect(new Date(then).getDate()).toBe(new Date(now).getDate());
  expect(relativeTime(then, now)).toBe('yesterday');
});

describe('relativeDay', () => {
  it.each([
    [ago(0), 'today'],
    [at(2026, 11, 29, 0, 0), 'today'],
    [ago(-HOUR), 'today'],
    [at(2026, 11, 28, 23, 59), 'yesterday'],
    [at(2026, 11, 26, 9, 0), '3 days ago'],
    [at(2026, 11, 15, 9, 0), '2 weeks ago'],
  ])('%s is "%s"', (iso, text) => {
    expect(relativeDay(iso, NOW)).toBe(text);
  });
});

describe('daysAsMonths', () => {
  it.each([
    [365, '12 months'],
    [30, '1 month'],
    [90, '3 months'],
  ])('%i days are %s', (days, text) => {
    expect(daysAsMonths(days)).toBe(text);
  });
});
