/**
 * /reviews: the history of the person who is signed in. The page itself holds nothing private: who is signed in and what
 * they reviewed comes from the API.
 */
import ReviewsPage from '@/components/account/reviews/ReviewsPage';
import { listDemoExamples } from '@/core';
import { accountMetadata, openAccountPage } from '@/lib/account-page.server';
import { exampleName } from '@/lib/demo-examples';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const generateMetadata = accountMetadata('Reviews');

export default async function Reviews() {
  const { signedIn, facts } = await openAccountPage();
  // A saved review of an example knows only its slug.
  const examples = Object.fromEntries(listDemoExamples().map((example) => [example.slug, exampleName(example)]));
  return <ReviewsPage signedIn={signedIn} examples={examples} facts={facts} />;
}
