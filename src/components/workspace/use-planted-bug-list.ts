'use client';

import { useEffect, useState } from 'react';

import type { PlantedBugs } from '@/lib/planted-bugs';

type BugList = Pick<PlantedBugs, 'bugs' | 'failed'>;

const FAILED: BugList = { bugs: null, failed: true };

/**
 * The planted bugs of one example, for the page of a saved review: its HTML never holds them, only how many there are.
 * Null loads nothing. The request and its checks come with it, so a visitor who does not ask loads neither.
 */
export function usePlantedBugList(slug: string | null): BugList {
  const [list, setList] = useState<BugList>({ bugs: null });
  useEffect(() => {
    if (slug === null) return;
    const controller = new AbortController();
    void loadBugs(slug, controller.signal).then((loaded) => {
      if (!controller.signal.aborted) setList(loaded);
    });
    return () => controller.abort();
  }, [slug]);
  return list;
}

async function loadBugs(slug: string, signal: AbortSignal): Promise<BugList> {
  try {
    const { loadDemoExamples } = await import('@/components/launch/load-demo-examples');
    const { examples } = await loadDemoExamples(signal);
    const bugs = examples.find((example) => example.slug === slug)?.bugs;
    return bugs === undefined ? FAILED : { bugs };
  } catch (error) {
    console.error('Failed to load the planted bugs:', error);
    return FAILED;
  }
}
