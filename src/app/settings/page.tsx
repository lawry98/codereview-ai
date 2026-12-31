/**
 * /settings: what the account and this browser remember, and the ways out. The page itself holds nothing private: who is
 * signed in comes from the API. Without an account it still has the options of the browser.
 */
import SettingsPage from '@/components/account/settings/SettingsPage';
import { appInstallUrl, getConfig } from '@/core';
import { accountMetadata, openAccountPage } from '@/lib/account-page.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const generateMetadata = accountMetadata('Settings');

export default async function Settings() {
  const { signedIn, facts } = await openAccountPage();
  return (
    <SettingsPage
      signedIn={signedIn}
      facts={facts}
      // The page of the App lets people choose for each of their accounts. Without its name: the list of their own.
      repositoriesUrl={appInstallUrl(getConfig().accounts.appSlug) ?? 'https://github.com/settings/installations'}
    />
  );
}
