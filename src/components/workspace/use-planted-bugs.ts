'use client';

import { useEffect, useMemo, useState } from 'react';

import type { SourceMark } from '@/components/source/SourcePane';
import { matchPlantedBugs, plantedMarks, type PlantedBugs } from '@/lib/planted-bugs';
import type { FindingView, ReviewModel } from '@/lib/review-model';

const NO_MARKS: readonly SourceMark[] = [];

interface Score {
  kept: readonly FindingView[];
  found: ReadonlyMap<string, string>;
}

/**
 * The planted bugs of a demo example once its review is finished, and never before: until then the page only says how
 * many there are, on the launch screen. `found` says which finding reported each; null until the bugs are there and that
 * is worked out. `marks` are for the source, while the list is open.
 */
export function usePlantedBugs(planted: PlantedBugs | null, { phase, kept }: Pick<ReviewModel, 'phase' | 'kept'>) {
  const finished = phase === 'done' || phase === 'stopped_early';
  const shown = finished ? planted : null;
  const bugs = shown?.bugs ?? null;

  const [score, setScore] = useState<Score | null>(null);
  useEffect(() => {
    if (bugs === null) return;
    let current = true;
    matchPlantedBugs(bugs, kept).then(
      (found) => {
        if (current) setScore({ kept, found });
      },
      // The rule could not be loaded: the list still says what was planted.
      (error) => console.error('Failed to score the planted bugs:', error),
    );
    return () => {
      current = false;
    };
  }, [bugs, kept]);

  const [open, setOpen] = useState(false);
  const onOpen = planted?.onOpen;
  useEffect(() => {
    if (open) onOpen?.();
  }, [open, onOpen]);
  const marks = useMemo(() => (open && bugs !== null ? plantedMarks(bugs) : NO_MARKS), [open, bugs]);

  return { shown, found: score?.kept === kept ? score.found : null, open, setOpen, marks };
}
