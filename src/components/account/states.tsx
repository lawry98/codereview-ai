'use client';

import { type ReactNode, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { LIST_EDGES } from '@/components/account/edges';
import SignInButton from '@/components/account/SignInButton';
import { Button } from '@/components/ui/button';
import { Announce } from '@/components/ui/copied';
import type { AccountFailure } from '@/lib/account-client';
import { ACCOUNT_ERRORS } from '@/lib/account-protocol';
import { useClientSession } from '@/lib/session-client';
import { cn } from '@/lib/utils';

/** What an account page shows in place of its content: that it is loading, that it failed, that there is none. */

/** Most answers are here before that, and a skeleton that comes and goes at once only flickers. */
const SKELETON_DELAY_MS = 200;

/**
 * Skeletons in the size of what comes. They take their room from the start and show after a moment. Where the sheet and
 * the pane both load, only one of them gets the `label`: it is said once.
 */
export function Loading({
  label,
  className,
  children,
}: {
  /** What is loading, for screen readers: "your reviews". */
  label?: string;
  className?: string;
  children?: ReactNode;
}) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), SKELETON_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <>
      {label !== undefined && (
        <p role="status" className="sr-only">
          Loading {label}
        </p>
      )}
      <div aria-hidden className={cn(!late && 'invisible', className)}>
        {children}
      </div>
    </>
  );
}

/** The part of an `AccountFailure` that is shown. */
export type LoadFailure = Pick<AccountFailure, 'code' | 'message' | 'retryAt'>;

/**
 * Why the content is missing, with the way on: another try, or a new sign-in where only that helps. It has no sides of its
 * own.
 */
export function LoadFailed({
  failure,
  label,
  retrying,
  onRetry,
  className,
}: {
  failure: LoadFailure;
  /** What did not load: "your reviews". Said while it loads again. */
  label: string;
  retrying: boolean;
  onRetry: () => void;
  className?: string;
}) {
  const worthTrying = useIsPast(failure.retryAt);
  if (failure.code === 'github_reauth' || failure.code === 'signed_out') {
    return <SignInNotice code={failure.code} inPlace className={className} />;
  }
  return (
    <div className={cn('text-sm', className)}>
      {/* An alert of its own each time, so a second failure is heard as well. */}
      {retrying ? (
        <p role="status">Loading {label}</p>
      ) : (
        <p role="alert" className="text-destructive">
          {failure.message}
        </p>
      )}
      {/* It stays while the content loads again, so it keeps the focus if that fails too. */}
      {worthTrying && (
        <Button type="button" variant="outline" size="sm" loading={retrying} onClick={onRetry} data-retry className="mt-2">
          {retrying ? 'Loading' : 'Try again'}
        </Button>
      )}
    </div>
  );
}

/** Whether `time` (epoch milliseconds) is over, kept up to date. Null is over. */
function useIsPast(time: number | null): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (time === null) return () => undefined;
      // A little later, because a timer can fire a moment early.
      const timer = setTimeout(onChange, Math.max(0, time - Date.now()) + 50);
      return () => clearTimeout(timer);
    },
    [time],
  );
  return useSyncExternalStore(
    subscribe,
    () => time === null || Date.now() >= time,
    () => time === null,
  );
}

/**
 * "Try again" goes once the content is there, also when that came without a press. If the button had the focus, the first
 * thing of the content takes it. Call what this returns together with the retry, because not every browser puts the focus
 * on a button that is pressed; `loaded` says that the content is on the page, `first` finds where the focus goes.
 */
export function useRetryFocus(loaded: boolean, first: () => HTMLElement | null | undefined): () => void {
  const wasThere = useRef(false);
  useEffect(() => {
    if (loaded) {
      if (wasThere.current && document.activeElement === document.body) first()?.focus();
      wasThere.current = false;
      return;
    }
    const onFocus = (event: FocusEvent) => {
      wasThere.current = event.target instanceof Element && event.target.closest('[data-retry]') !== null;
    };
    document.addEventListener('focusin', onFocus);
    return () => document.removeEventListener('focusin', onFocus);
  }, [loaded, first]);
  return () => {
    wasThere.current = true;
  };
}

/**
 * In the pane, in place of what was private: the sign-in is over, or GitHub wants a new one. The person comes back to this
 * page.
 */
export function SignInNotice({
  code = 'signed_out',
  inPlace = false,
  className,
}: {
  code?: 'signed_out' | 'github_reauth';
  /** It stands where something else would, which has its own sides. */
  inPlace?: boolean;
  className?: string;
}) {
  const session = useClientSession();
  // Signing out was the person's own wish; the page is about to go.
  if (session.state === 'signed_out' && session.leaving) return null;
  return (
    <div className={cn(!inPlace && [LIST_EDGES, 'pt-[22px] pb-6'], className)}>
      <p role="alert" className="text-base">
        {ACCOUNT_ERRORS[code].message}
      </p>
      <SignInButton className="mt-3">{code === 'signed_out' ? 'Sign in with GitHub' : 'Sign in again'}</SignInButton>
    </div>
  );
}

/** A pane without content: what is missing, and what to do about it. */
export function EmptyPane({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className={cn(LIST_EDGES, 'pt-[22px] pb-6')}>
      <h2 className="text-lg font-semibold tracking-[-0.005em]">{title}</h2>
      <Announce>{title}</Announce>
      <div className="mt-1 max-w-[62ch] text-base text-foreground-soft">{children}</div>
    </div>
  );
}
