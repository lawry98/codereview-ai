'use client';

import { useEffect, useState, type ComponentType } from 'react';

import { whenIdle } from '@/lib/when-idle';

/** Loaded once per page load, when the page has nothing better to do: the line is of no use before that. */
let loaded: ComponentType<{ byokActive: boolean }> | null = null;

/**
 * One line on what the server runs, so nobody takes a simulated review for a real one. It is empty while that is not
 * known. Its place is kept, a second row where the sheet is too narrow for one, so nothing moves when it arrives.
 */
export default function ServerLine({ byokActive }: { byokActive: boolean }) {
  const [Sentence, setSentence] = useState(() => loaded);

  useEffect(() => {
    if (loaded !== null) return;
    return whenIdle(() => {
      import('@/components/launch/ServerSentence').then(
        ({ default: component }) => {
          loaded = component;
          setSentence(() => component);
        },
        () => {}, // the page is complete without it
      );
    });
  }, []);

  return (
    <div className="@container text-sm text-muted-foreground">
      <p className="min-h-[1lh] @max-[27.5em]:min-h-[2lh]">{Sentence !== null && <Sentence byokActive={byokActive} />}</p>
    </div>
  );
}
