/**
 * /reviews: the history of the person who is signed in. The page itself holds nothing private: who is signed in and what
 * they reviewed comes from the API.
 */
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';

import ReviewsPage from '@/components/account/reviews/ReviewsPage';
import { listDemoExamples } from '@/core';
import { readPageAccess } from '@/lib/account-guard';
import { exampleName } from '@/lib/demo-examples';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Reviews', robots: { index: false, follow: false } };

export default async function Reviews() {
  const access = await readPageAccess(await headers());
  if (!access.enabled) notFound();
  // A saved review of an example knows only its slug.
  const examples = Object.fromEntries(listDemoExamples().map((example) => [example.slug, exampleName(example)]));
  return <ReviewsPage signedIn={access.signedIn} examples={examples} />;
}
