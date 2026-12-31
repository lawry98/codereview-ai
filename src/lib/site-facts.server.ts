/** What the pages of accounts say about this deployment (`SiteFacts`), from its settings. Server only. */
import { accountKeeps } from '@/app/api/account/settings/keeps';
import type { SiteFacts } from '@/components/account/site-facts';
import { type CoreConfig, reviewsAutomatically } from '@/core';

export function siteFacts(config: Pick<CoreConfig, 'githubApp' | 'share' | 'store'>): SiteFacts {
  return { shareLinkDays: accountKeeps(config).shareLinkDays, automaticReviews: reviewsAutomatically(config) };
}
