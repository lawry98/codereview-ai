import { type CoreConfig, HISTORY_DAYS, MAX_HISTORY_ENTRIES, MEMORY_STORE_MAX_TTL_SECONDS } from '@/core';
import type { SettingsBody } from '@/lib/account-protocol';

const SECONDS_PER_DAY = 24 * 60 * 60;

/** How much this server keeps for an account, and for how long. Runs in memory live a day at most (`saveRun`). */
export function accountKeeps({ share, store }: Pick<CoreConfig, 'share' | 'store'>): SettingsBody['keeps'] {
  const linkSeconds =
    store.kind === 'memory' ? Math.min(share.ttlSeconds, MEMORY_STORE_MAX_TTL_SECONDS) : share.ttlSeconds;
  return { maxReviews: MAX_HISTORY_ENTRIES, days: HISTORY_DAYS, shareLinkDays: linkSeconds / SECONDS_PER_DAY };
}
