/**
 * /pulls: the pull requests of the repositories that the GitHub App is installed on. The page itself holds nothing
 * private: who is signed in and what is connected comes from the API. GitHub sends people here after an installation
 * (`setup_url` in app.yml) and adds parameters of its own, which nothing reads.
 */
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';

import PullsPage from '@/components/account/pulls/PullsPage';
import { ConfigError, createProvider, getConfig } from '@/core';
import { readPageAccess } from '@/lib/account-guard';
import { PULLS_PATH } from '@/lib/account-protocol';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Pull requests', robots: { index: false, follow: false } };

export interface PullsProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function Pulls({ searchParams }: PullsProps) {
  const access = await readPageAccess(await headers());
  if (!access.enabled) notFound();
  const { repo } = await searchParams;
  return (
    <PullsPage
      signedIn={access.signedIn}
      returnTo={typeof repo === 'string' ? `${PULLS_PATH}?${new URLSearchParams({ repo })}` : PULLS_PATH}
      simulated={isSimulated()}
    />
  );
}

/** Whether reviews on this server are made up by the Mock provider. No on a server that is not set up right. */
function isSimulated(): boolean {
  try {
    return createProvider({ config: getConfig() }).simulated;
  } catch (error) {
    if (error instanceof ConfigError) return false;
    throw error;
  }
}
