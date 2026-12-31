'use client';

import { type RefObject, useEffect, useRef } from 'react';

/**
 * When the sign-in ends while somebody uses the page, what had the focus goes with everything that was private. The heading
 * takes it, right before the message and the button that follow. `hasContent`: there was something to use.
 */
export function useHeadingAtEnd(ended: boolean, hasContent: boolean, heading: RefObject<HTMLElement | null>): void {
  const hadContent = useRef(false);
  useEffect(() => {
    if (ended && hadContent.current && document.activeElement === document.body) heading.current?.focus();
    hadContent.current = !ended && (hasContent || hadContent.current);
  }, [ended, hasContent, heading]);
}
