'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { z } from 'zod';

import { DemoExampleSummarySchema, type DemoExampleSummary } from '@/core/demo/schema';
import type { PlantedBugs } from '@/lib/planted-bugs';
import { DEMO_EXAMPLES_ENDPOINT } from '@/lib/run-protocol';
import { SUPPORTED_LANGUAGES } from '@/types';

/** `GET DEMO_EXAMPLES_ENDPOINT`'s body. */
export const DemoExamplesResponseSchema = z.object({ examples: z.array(DemoExampleSummarySchema) });

export const DEMO_EXAMPLES_MESSAGES = {
  network: 'The examples could not be loaded. Check your connection.',
  unavailable: 'The examples could not be loaded.',
  invalid: 'The examples could not be loaded: the server sent an unexpected list.',
  empty: 'No examples are available yet.',
  noRecording: 'No recorded review yet. Run it live instead.',
} as const;

/** The example the launch screen opens with, when the catalog has it. */
export const DEFAULT_EXAMPLE_SLUG = 'ts-sql-injection';

export interface DemoExamplesState {
  examples: DemoExampleSummary[];
  loading: boolean;
  /** Why the list could not be loaded, as a user-facing message; null when it loaded. It stays while it loads again. */
  error: string | null;
}

export interface UseDemoExamples extends DemoExamplesState {
  /** Loads the list again, after an error. */
  retry: () => void;
}

const LOADING: DemoExamplesState = { examples: [], loading: true, error: null };

/** The example that is open at first is the first of the list; the others keep their order. */
function defaultFirst(examples: DemoExampleSummary[]): DemoExampleSummary[] {
  const rank = ({ slug }: DemoExampleSummary) => (slug === DEFAULT_EXAMPLE_SLUG ? 0 : 1);
  return [...examples].sort((a, b) => rank(a) - rank(b));
}

/** Loads and validates the bundled demo examples on mount, and again on `retry()`; aborted on unmount. */
export function useDemoExamples(): UseDemoExamples {
  const [state, setState] = useState<DemoExamplesState>(LOADING);
  const controllerRef = useRef<AbortController | null>(null);

  const load = useCallback(() => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    void loadDemoExamples(controller.signal).then((result) => {
      if (!controller.signal.aborted) setState({ ...result, loading: false });
    });
  }, []);

  useEffect(() => {
    load();
    return () => controllerRef.current?.abort();
  }, [load]);

  const retry = useCallback(() => {
    // The message stays until there is another answer: the button beside it must not go while it has focus.
    setState((current) => ({ ...current, loading: true }));
    load();
  }, [load]);

  return { ...state, retry };
}

async function loadDemoExamples(signal: AbortSignal): Promise<Omit<DemoExamplesState, 'loading'>> {
  let response: Response;
  try {
    response = await fetch(DEMO_EXAMPLES_ENDPOINT, { headers: { Accept: 'application/json' }, signal });
  } catch {
    return { examples: [], error: DEMO_EXAMPLES_MESSAGES.network };
  }
  if (!response.ok) return { examples: [], error: DEMO_EXAMPLES_MESSAGES.unavailable };

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    return { examples: [], error: DEMO_EXAMPLES_MESSAGES.invalid };
  }
  const parsed = DemoExamplesResponseSchema.safeParse(data);
  if (!parsed.success) return { examples: [], error: DEMO_EXAMPLES_MESSAGES.invalid };
  return { examples: defaultFirst(parsed.data.examples), error: null };
}

/**
 * The planted bugs of one example, for the page of a saved review: its HTML never holds them, only how many there are.
 * Null loads nothing.
 */
export function usePlantedBugList(slug: string | null): Pick<PlantedBugs, 'bugs' | 'failed'> {
  const [list, setList] = useState<Pick<PlantedBugs, 'bugs' | 'failed'>>({ bugs: null });
  useEffect(() => {
    if (slug === null) return;
    const controller = new AbortController();
    void loadDemoExamples(controller.signal).then(({ examples }) => {
      if (controller.signal.aborted) return;
      const bugs = examples.find((example) => example.slug === slug)?.bugs ?? null;
      setList({ bugs, failed: bugs === null });
    });
    return () => controller.abort();
  }, [slug]);
  return list;
}

/** "TypeScript", or "TypeScript, SQL" for an example in more than one language. */
export function exampleLanguages(example: Pick<DemoExampleSummary, 'languages'>): string {
  return example.languages
    .map((language) => SUPPORTED_LANGUAGES.find((option) => option.value === language)?.label ?? language)
    .join(', ');
}
