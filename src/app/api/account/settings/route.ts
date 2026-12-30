import { z } from 'zod';

import { isEpochCurrent, readAccountSettings, REVIEW_MODES, saveAccountSettings } from '@/core';
import { accountError, accountJson, accountRoute } from '@/lib/account-guard';
import type { SettingsBody } from '@/lib/account-protocol';

import { accountKeeps } from './keeps';

export const dynamic = 'force-dynamic';

/** GET /api/account/settings: the settings, and what this server keeps. */
export const { GET } = accountRoute('GET', { bucket: 'read' }, async ({ ctx }) => {
  const { reviewMode } = await readAccountSettings(ctx.store, ctx.session.accountId);
  return accountJson<SettingsBody>({ reviewMode, keeps: accountKeeps(ctx.config) });
});

/** PATCH /api/account/settings: stores them and answers like GET. */
export const { PATCH } = accountRoute(
  'PATCH',
  { bucket: 'write', body: { reviewMode: z.enum(REVIEW_MODES) } },
  async ({ ctx, body: { reviewMode } }) => {
    const { config, session, store } = ctx;
    const saved = await saveAccountSettings(store, session.accountId, { reviewMode }, {
      // Not whether the session is alive: a setting must outlive a normal sign-out at the same moment.
      stillAllowed: () => isEpochCurrent(store, session),
    });
    return saved ? accountJson<SettingsBody>({ reviewMode, keeps: accountKeeps(config) }) : accountError('signed_out');
  },
);
