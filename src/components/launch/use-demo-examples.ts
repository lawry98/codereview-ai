'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { loadDemoExamples } from '@/components/launch/load-demo-examples';
import type { DemoExampleSummary } from '@/core/demo/schema';
import { SUPPORTED_LANGUAGES } from '@/types';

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
      if (!controller.signal.aborted) setState({ ...result, examples: defaultFirst(result.examples), loading: false });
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

/** "TypeScript", or "TypeScript, SQL" for an example in more than one language. */
export function exampleLanguages(example: Pick<DemoExampleSummary, 'languages'>): string {
  return example.languages
    .map((language) => SUPPORTED_LANGUAGES.find((option) => option.value === language)?.label ?? language)
    .join(', ');
}
