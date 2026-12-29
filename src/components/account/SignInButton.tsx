'use client';

import { type ReactNode, useEffect, useState } from 'react';
import { flushSync } from 'react-dom';

import { Button } from '@/components/ui/button';
import { RETURN_TO_FIELD, SIGN_IN_ENDPOINT } from '@/lib/account-protocol';

/**
 * Leads to GitHub. It is a form and not a link, because it changes something on the server; that also works before the page
 * has its JavaScript.
 */
export function SignInForm({
  returnTo,
  className,
  children,
}: {
  /** The path to come back to. Without it, the page that is open at the moment of the press. */
  returnTo?: string;
  className?: string;
  /** The button. `pending` from the press on, until the browser has left. */
  children: (pending: boolean) => ReactNode;
}) {
  const [target, setTarget] = useState<string | null>(null);
  const pending = target !== null;

  // Back can bring the page out of the browser's memory with the button still waiting.
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) setTarget(null);
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, []);

  return (
    <form
      method="post"
      action={SIGN_IN_ENDPOINT}
      className={className}
      onSubmit={() => {
        const { pathname, search, hash } = window.location;
        // The browser reads the field right after this, so it has to be there by then.
        flushSync(() => setTarget(returnTo ?? pathname + search + hash));
      }}
    >
      <input type="hidden" name={RETURN_TO_FIELD} value={target ?? returnTo ?? '/'} readOnly />
      {children(pending)}
    </form>
  );
}

/** The button of that form in the look of every other button. */
export default function SignInButton({
  returnTo,
  children = 'Sign in with GitHub',
  variant = 'primary',
  size = 'default',
  className,
  buttonClassName,
}: {
  returnTo?: string;
  children?: ReactNode;
  variant?: 'primary' | 'outline';
  size?: 'default' | 'sm' | 'field';
  className?: string;
  buttonClassName?: string;
}) {
  return (
    <SignInForm returnTo={returnTo} className={className}>
      {(pending) => (
        <Button type="submit" variant={variant} size={size} loading={pending} className={buttonClassName}>
          {pending ? 'Opening GitHub' : children}
        </Button>
      )}
    </SignInForm>
  );
}
