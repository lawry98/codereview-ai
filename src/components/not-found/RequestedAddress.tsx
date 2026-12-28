'use client';

import { useSyncExternalStore } from 'react';

const subscribe = (onChange: () => void) => {
  window.addEventListener('popstate', onChange);
  return () => window.removeEventListener('popstate', onChange);
};
const address = () => window.location.pathname;
/** The page is prerendered once for every unknown address, so the server cannot know which one was asked for. */
const serverAddress = () => null;

/** The address that has nothing behind it, as line 404 of a listing, so a visitor can check it for a typing mistake. */
export default function RequestedAddress() {
  const path = useSyncExternalStore(subscribe, address, serverAddress);
  return (
    <p className="grid min-h-(--panebar-h) grid-cols-[calc(var(--gutter-mark)+var(--gutter-num))_var(--gutter-sign)_minmax(0,1fr)] items-center border-b border-border bg-surface-code py-2 pr-5 font-mono text-code">
      <span aria-hidden className="pr-1.5 text-right text-xs text-line-number">
        404
      </span>
      <span />
      <span className="[overflow-wrap:anywhere] text-code-foreground">
        {path !== null && (
          <>
            <span className="sr-only">Not found: </span>
            {path}
          </>
        )}
      </span>
    </p>
  );
}
