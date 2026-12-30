'use client';

import { type ComponentType, type ReactNode, useEffect, useState } from 'react';

import type { AccountStart } from '@/components/launch/AccountStart';
import { mayBeSignedIn } from '@/components/shell/sign-in-hint';

type Watch = ComponentType<{ onChange: (account: AccountStart | null) => void }>;

/** What the start page has for somebody who is signed in, else null. Put `watch` anywhere on the page. */
export function useAccountStart(): { account: AccountStart | null; watch: ReactNode } {
  const [account, setAccount] = useState<AccountStart | null>(null);
  const [Watch, setWatch] = useState<Watch | null>(null);

  useEffect(() => {
    if (!mayBeSignedIn()) return;
    let wanted = true;
    import('@/components/launch/AccountStart').then(
      ({ default: component }) => wanted && setWatch(() => component),
      () => {}, // the page is complete without it
    );
    return () => {
      wanted = false;
    };
  }, []);

  return { account, watch: Watch !== null && <Watch onChange={setAccount} /> };
}
