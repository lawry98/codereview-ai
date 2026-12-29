import { z } from 'zod';

import { DemoExampleSummarySchema, type DemoExampleSummary } from '@/core/demo/schema';
import { DEMO_EXAMPLES_ENDPOINT } from '@/lib/run-protocol';

/** `GET DEMO_EXAMPLES_ENDPOINT`'s body. */
export const DemoExamplesResponseSchema = z.object({ examples: z.array(DemoExampleSummarySchema) });

export const DEMO_EXAMPLES_MESSAGES = {
  network: 'The examples could not be loaded. Check your connection.',
  unavailable: 'The examples could not be loaded.',
  invalid: 'The examples could not be loaded: the server sent an unexpected list.',
  empty: 'No examples are available yet.',
  noRecording: 'No recorded review yet. Run it live instead.',
} as const;

/** Loads and validates the list; a list that did not load is empty, with the reason. */
export async function loadDemoExamples(
  signal: AbortSignal,
): Promise<{ examples: DemoExampleSummary[]; error: string | null }> {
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
