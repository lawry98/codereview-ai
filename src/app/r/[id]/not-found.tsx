/** `/r/<id>` for an id that never existed or whose review has expired: the server cannot tell the two apart. */
import Link from 'next/link';

import NotFoundPage from '@/components/not-found/NotFoundPage';
import { Button } from '@/components/ui/button';
import { sharePath } from '@/lib/run-protocol';

/** A bundled recording: it never expires. */
const EXAMPLE_ID = 'demo-ts-sql-injection';

export default function ReviewNotFound() {
  return (
    <NotFoundPage
      title="This review is not available"
      actions={
        <>
          <Button asChild>
            <Link href="/">Start a review</Link>
          </Button>
          <Button asChild variant="outline">
            <Link href={sharePath(EXAMPLE_ID)}>Open an example review</Link>
          </Button>
        </>
      }
    >
      <p>The link may be mistyped, or it has expired. Shared reviews are kept for a limited time.</p>
      <p>If someone sent you this link, ask them to run the review again and send a new one.</p>
    </NotFoundPage>
  );
}
