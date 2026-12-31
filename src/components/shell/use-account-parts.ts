'use client';

import { useEffect, useState } from 'react';

import { mayBeSignedIn } from '@/components/shell/sign-in-hint';
import { whenIdle } from '@/lib/when-idle';

type AccountParts = typeof import('@/components/shell/AccountControl');

/**
 * The account parts of the header, null until they are there. They come after the page: at once in a browser where
 * somebody signed in, else when there is nothing better to do. They find out themselves whether there is a place for them.
 */
export function useAccountParts(): AccountParts | null {
  const [parts, setParts] = useState<AccountParts | null>(null);

  useEffect(() => {
    let wanted = true;
    const load = () => {
      import('@/components/shell/AccountControl').then(
        (loaded) => wanted && setParts(loaded),
        () => {}, // everything but the account works without them
      );
    };
    const callOff = mayBeSignedIn() ? load() : whenIdle(load);
    return () => {
      wanted = false;
      callOff?.();
    };
  }, []);

  return parts;
}
