/**
 * What the pages of accounts have in common on the server: they are not there while accounts are off, not for search engines,
 * and all they know about a person is whether somebody is signed in.
 *
 *     export const generateMetadata = accountMetadata('Reviews');
 *     export default async function Reviews() {
 *       const { signedIn, facts } = await openAccountPage();
 */
import { cache } from 'react';
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';

import type { SiteFacts } from '@/components/account/site-facts';
import { getConfig } from '@/core';
import { readPageAccess } from '@/lib/account-guard';
import { siteFacts } from '@/lib/site-facts.server';

/** One look per request, for the title and the page. */
const readAccess = cache(async () => readPageAccess(await headers()));

/** Ends as a 404 while accounts are off. */
export async function openAccountPage(): Promise<{ signedIn: boolean; facts: SiteFacts }> {
  const access = await readAccess();
  if (!access.enabled) notFound();
  return { signedIn: access.signedIn, facts: siteFacts(getConfig()) };
}

/**
 * The title of such a page. A fixed `metadata` would put it into the tab of the 404 as well, once the page has its
 * JavaScript.
 */
export function accountMetadata(title: string): () => Promise<Metadata> {
  return async () => ({
    title: (await readAccess()).enabled ? title : 'Page not found',
    robots: { index: false, follow: false },
  });
}
