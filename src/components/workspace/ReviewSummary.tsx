'use client';

import { useLayoutEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { summaryText } from '@/lib/format';
import { cn } from '@/lib/utils';

/** About three lines of the sheet: what the server and the first paint go by, before the text can be measured. */
const LONG_SUMMARY = 160;

/**
 * The reviewer's summary, three lines of it until "More" is pressed: the findings below are what the visitor came for.
 * The whole text is always in the page, so find in page, screen readers and a page without JavaScript have all of it.
 */
export default function ReviewSummary({ summary }: { summary: string }) {
  const text = summaryText(summary);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(text.length > LONG_SUMMARY);
  const paragraph = useRef<HTMLParagraphElement>(null);

  useLayoutEffect(() => {
    const element = paragraph.current;
    if (element === null || expanded || typeof ResizeObserver === 'undefined') return;
    // The sheet can be made wider, and then the same text needs fewer lines.
    const observer = new ResizeObserver(() => setOverflows(element.scrollHeight > element.clientHeight + 1));
    observer.observe(element);
    return () => observer.disconnect();
  }, [expanded, text]);

  return (
    <div className="mt-2.5">
      <p
        ref={paragraph}
        id="review-summary-text"
        className={cn(
          '[overflow-wrap:anywhere] whitespace-pre-line',
          !expanded && 'line-clamp-3 [@media(scripting:none)]:line-clamp-none',
        )}
      >
        {text}
      </p>
      {(overflows || expanded) && (
        <Button
          type="button"
          variant="link"
          size="sm"
          aria-expanded={expanded}
          aria-controls="review-summary-text"
          aria-label={expanded ? 'Less of the summary' : 'More of the summary'}
          className="text-sm text-muted-foreground [@media(scripting:none)]:hidden"
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? 'Less' : 'More'}
        </Button>
      )}
    </div>
  );
}
