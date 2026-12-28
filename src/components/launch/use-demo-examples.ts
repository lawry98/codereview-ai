'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { z } from 'zod';

import { DemoExampleSummarySchema, type DemoExampleSummary } from '@/core/demo/schema';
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
  /** Why the list could not be loaded, as a user-facing message; null when it loaded (or is loading). */
  error: string | null;
}

export interface UseDemoExamples extends DemoExamplesState {
  /** Loads the list again, after an error. */
  retry: () => void;
}

const LOADING: DemoExamplesState = { examples: [], loading: true, error: null };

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
    setState(LOADING);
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
  return { examples: parsed.data.examples, error: null };
}

/** The example's title without its closing "(TypeScript, Express)": the list has a column for the language. */
export function exampleName(example: Pick<DemoExampleSummary, 'title'>): string {
  return example.title.replace(/\s*\([^()]*\)$/, '') || example.title;
}

/** "TypeScript", or "TypeScript, SQL" for an example in more than one language. */
export function exampleLanguages(example: Pick<DemoExampleSummary, 'languages'>): string {
  return example.languages
    .map((language) => SUPPORTED_LANGUAGES.find((option) => option.value === language)?.label ?? language)
    .join(', ');
}
