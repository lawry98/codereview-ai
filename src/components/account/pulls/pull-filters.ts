import type { ReviewMode } from '@/core/events';
import type { PullState } from '@/lib/account-protocol';

/** What somebody chose on `/pulls`, besides the repository, which is in the address. */
export interface PullFilters {
  /** Asked of GitHub; the next two work on what is loaded. */
  state: PullState;
  drafts: boolean;
  search: string;
  /** How many pages of the list are loaded. */
  pages: number;
  /** Null until the switch is used: it stands as the account says. */
  mode: ReviewMode | null;
}

export const FIRST_FILTERS: PullFilters = { state: 'open', drafts: true, search: '', pages: 1, mode: null };

const STATES: readonly unknown[] = ['open', 'closed', 'all'] satisfies PullState[];
const MODES: readonly unknown[] = [null, 'single-agent', 'multi-agent'] satisfies (ReviewMode | null)[];
/** More are not loaded again by a step back: each one is a request to GitHub. */
const MAX_PAGES_AGAIN = 5;

/** From an entry of the browser's history. */
export function readFilters(value: unknown): PullFilters | null {
  if (typeof value !== 'object' || value === null) return null;
  const { state, drafts, search, pages, mode } = value as Record<string, unknown>;
  if (!STATES.includes(state) || typeof drafts !== 'boolean' || typeof search !== 'string') return null;
  if (!Number.isInteger(pages) || (pages as number) < 1 || !MODES.includes(mode)) return null;
  return {
    state: state as PullState,
    drafts,
    search,
    pages: Math.min(pages as number, MAX_PAGES_AGAIN),
    mode: mode as ReviewMode | null,
  };
}
