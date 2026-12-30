import { type Period, PERIODS } from '@/lib/dashboard';

/** Reviews in the list at first, and with each press on "Show more". */
export const ROWS_PER_PAGE = 50;

/** What somebody chose on `/reviews`. */
export interface ReviewFilters {
  period: Period;
  /** A key of `lib/dashboard.ts`, or null for all of them. */
  repository: string | null;
  search: string;
  /** How many rows the list may have. */
  shown: number;
}

export const FIRST_FILTERS: ReviewFilters = { period: '13w', repository: null, search: '', shown: ROWS_PER_PAGE };

/** From an entry of the browser's history. */
export function readFilters(value: unknown): ReviewFilters | null {
  if (typeof value !== 'object' || value === null) return null;
  const { period, repository, search, shown } = value as Record<string, unknown>;
  if (typeof period !== 'string' || !Object.hasOwn(PERIODS, period)) return null;
  if ((repository !== null && typeof repository !== 'string') || typeof search !== 'string') return null;
  if (!Number.isInteger(shown) || (shown as number) < ROWS_PER_PAGE) return null;
  return { period: period as Period, repository, search, shown: shown as number };
}
