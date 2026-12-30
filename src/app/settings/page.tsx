/**
 * /settings: what the account and this browser remember, and the ways out. The page itself holds nothing private: who is
 * signed in comes from the API. Without an account it still has the options of the browser.
 */
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';

import { accountKeeps } from '@/app/api/account/settings/keeps';
import SettingsPage from '@/components/account/settings/SettingsPage';
import { appInstallUrl, getConfig } from '@/core';
import { readPageAccess } from '@/lib/account-guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Settings', robots: { index: false, follow: false } };

export default async function Settings() {
  const access = await readPageAccess(await headers());
  if (!access.enabled) notFound();
  const config = getConfig();

  return (
    <SettingsPage
      signedIn={access.signedIn}
      keeps={accountKeeps(config)}
      // The page of the App lets people choose for each of their accounts. Without its name: the list of their own.
      repositoriesUrl={appInstallUrl(config.accounts.appSlug) ?? 'https://github.com/settings/installations'}
    />
  );
}
