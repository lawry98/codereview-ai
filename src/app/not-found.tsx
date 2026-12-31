/** The page for every address the app does not have. An unknown or expired review has its own, in `r/[id]`. */
import type { Metadata } from 'next';
import Link from 'next/link';

import NotFoundPage from '@/components/not-found/NotFoundPage';
import { Button } from '@/components/ui/button';

export const metadata: Metadata = { title: 'Page not found' };

export default function NotFound() {
  return (
    <NotFoundPage
      title="Page not found"
      actions={
        <Button asChild>
          <Link href="/">Start a review</Link>
        </Button>
      }
    >
      <p>Nothing lives at this address. Check it for a typing mistake, or start a review.</p>
    </NotFoundPage>
  );
}
