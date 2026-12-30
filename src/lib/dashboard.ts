/**
 * The figures of `/reviews`, computed from the entries of the history and nothing else. Pure and client-safe: figures,
 * chart and list all come from the same rule for what is in the period, so they always agree.
 */
import type { HistoryItem } from '@/lib/account-protocol';

/** Whole weeks (from Monday, UTC) or whole months, the current one included. */
export type Period = '5w' | '13w' | '12m';

export const PERIODS: Readonly<Record<Period, { unit: 'week' | 'month'; count: number }>> = {
  '5w': { unit: 'week', count: 5 },
  '13w': { unit: 'week', count: 13 },
  '12m': { unit: 'month', count: 12 },
};

/** Stands for all reviews of demo examples: six examples are not six repositories. No repository has this key. */
export const EXAMPLES_KEY = 'examples';

export interface SeverityCounts {
  critical: number;
  warning: number;
  info: number;
}

/** One week or month. */
export interface Bucket extends SeverityCounts {
  /** Its first day in UTC: `2026-12-28`. */
  start: string;
  reviews: number;
  /** Of these reviews, the ones that failed, and the ones that ended before they had read everything. */
  failed: number;
  stoppedEarly: number;
}

export interface RepositoryChoice {
  /** `owner/repo` in lower case, or `EXAMPLES_KEY`. */
  key: string;
  label: string;
  /** How many of its reviews are listed in the period. */
  reviews: number;
}

/** Everything but `repositories` is about the repository that was asked for. */
export interface Dashboard extends SeverityCounts {
  /** The counted reviews. A failed one is among them, but not what it had found until then. */
  reviews: number;
  failed: number;
  /** Ended by a limit: counted with what they found, although there may be more. */
  stoppedEarly: number;
  resolved: number;
  dismissed: number;
  /** All counted reviews are simulated. */
  simulated: boolean;
  /** Simulated reviews that are listed but not counted, because there are real ones. */
  simulatedLeftOut: number;
  /** Listed reviews that cannot be opened any more. */
  unavailable: number;
  /** Null when no cost is known; else what `known` of the `of` counted reviews cost together. */
  cost: { usd: number; known: number; of: number } | null;
  /** Oldest first, the empty ones included. */
  buckets: Bucket[];
  /** Those with a review in the period, most reviews first, and the one that was asked for in any case. */
  repositories: RepositoryChoice[];
}

export interface DashboardOptions {
  period: Period;
  /** A key, or null for all of them. */
  repository: string | null;
  now: Date;
}

const DAY = 86_400_000;

/** Midnight UTC at the start of each week or month, oldest first. */
function bucketStarts(period: Period, now: Date): number[] {
  const { unit, count } = PERIODS[period];
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  // Sunday is 0, and a week starts on Monday.
  const monday = Date.UTC(year, month, now.getUTCDate() - ((now.getUTCDay() + 6) % 7));
  return Array.from({ length: count }, (_, index) => {
    const back = count - 1 - index;
    return unit === 'week' ? monday - back * 7 * DAY : Date.UTC(year, month - back, 1);
  });
}

/** Where a review belongs, -1 before the period. Clocks differ a little, so one from the future belongs to today. */
function bucketOf(item: HistoryItem, starts: readonly number[]): number {
  const at = Date.parse(item.createdAt);
  return starts.findLastIndex((start) => start <= at);
}

export function inPeriod(item: HistoryItem, period: Period, now: Date): boolean {
  return bucketOf(item, bucketStarts(period, now)) >= 0;
}

export function repositoryKey({ target }: HistoryItem): string {
  return target.kind === 'demo' ? EXAMPLES_KEY : `${target.owner}/${target.repo}`.toLowerCase();
}

function repositoryLabel({ target }: HistoryItem): string {
  return target.kind === 'demo' ? 'Examples' : `${target.owner}/${target.repo}`;
}

/** What a review adds to the findings. The list says only "Failed" for one that failed, so it adds none. */
export function findingsOf({ status, critical, warning, info }: HistoryItem): SeverityCounts {
  return status === 'error' ? { critical: 0, warning: 0, info: 0 } : { critical, warning, info };
}

export function totalFindings({ critical, warning, info }: SeverityCounts): number {
  return critical + warning + info;
}

/** `items` as the server sends them: newest first. */
export function buildDashboard(items: readonly HistoryItem[], { period, repository, now }: DashboardOptions): Dashboard {
  const starts = bucketStarts(period, now);
  const listed = items.flatMap((item) => {
    const bucket = bucketOf(item, starts);
    return bucket < 0 ? [] : [{ item, bucket }];
  });
  const chosen = listed.filter(({ item }) => repository === null || repositoryKey(item) === repository);
  const simulated = chosen.length > 0 && chosen.every(({ item }) => item.simulated);
  const counted = simulated ? chosen : chosen.filter(({ item }) => !item.simulated);

  const buckets = starts.map((start) => ({
    start: new Date(start).toISOString().slice(0, 10),
    reviews: 0,
    failed: 0,
    stoppedEarly: 0,
    critical: 0,
    warning: 0,
    info: 0,
  }));
  const total = { reviews: 0, failed: 0, stoppedEarly: 0, critical: 0, warning: 0, info: 0, resolved: 0, dismissed: 0 };
  const cost = { usd: 0, known: 0, of: counted.length };
  for (const { item, bucket } of counted) {
    const { critical, warning, info } = findingsOf(item);
    for (const into of [buckets[bucket], total]) {
      into.reviews += 1;
      if (item.status === 'error') into.failed += 1;
      else if (item.stoppedEarly) into.stoppedEarly += 1;
      into.critical += critical;
      into.warning += warning;
      into.info += info;
    }
    if (item.costUsd !== null) {
      cost.usd += item.costUsd;
      cost.known += 1;
    }
    if (item.status !== 'error') {
      total.resolved += item.resolved;
      total.dismissed += item.dismissed;
    }
  }

  return {
    ...total,
    simulated,
    simulatedLeftOut: chosen.length - counted.length,
    unavailable: chosen.filter(({ item }) => !item.linkAlive).length,
    cost: cost.known === 0 ? null : cost,
    buckets,
    repositories: repositoriesOf(
      listed.map(({ item }) => item),
      repository === null ? undefined : items.find((item) => repositoryKey(item) === repository),
    ),
  };
}

function repositoriesOf(listed: readonly HistoryItem[], chosen: HistoryItem | undefined): RepositoryChoice[] {
  const choices = new Map<string, RepositoryChoice>();
  const choiceOf = (item: HistoryItem): RepositoryChoice => {
    const key = repositoryKey(item);
    let choice = choices.get(key);
    if (choice === undefined) {
      // From the newest review, so a repository whose spelling changed has the one of today.
      choice = { key, label: repositoryLabel(item), reviews: 0 };
      choices.set(key, choice);
    }
    return choice;
  };
  for (const item of listed) choiceOf(item).reviews += 1;
  if (chosen !== undefined) choiceOf(chosen);
  return [...choices.values()].sort((a, b) => b.reviews - a.reviews || a.label.localeCompare(b.label, 'en'));
}
