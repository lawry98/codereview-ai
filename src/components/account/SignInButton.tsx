'use client';

import { type ReactNode, useEffect, useState } from 'react';
import { flushSync } from 'react-dom';

import { Button } from '@/components/ui/button';
import { RETURN_TO_FIELD, SIGN_IN_ENDPOINT } from '@/lib/account-protocol';

/**
 * Leads to GitHub. It is a form and not a link, because it changes something on the server; that also works before the page
 * has its JavaScript.
 */
export default function SignInButton({
  returnTo,
  children = 'Sign in with GitHub',
  variant = 'primary',
  size = 'default',
  className,
  buttonClassName,
}: {
  /** The path to come back to. Without it, the page that is open at the moment of the press. */
  returnTo?: string;
  children?: ReactNode;
  variant?: 'primary' | 'outline';
  size?: 'default' | 'sm' | 'field';
  /** Of the form. */
  className?: string;
  buttonClassName?: string;
}) {
  /** Set from the press on, until the browser has left. */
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
      <Button type="submit" variant={variant} size={size} loading={pending} className={buttonClassName}>
        {pending ? 'Opening GitHub' : children}
      </Button>
    </form>
  );
}
