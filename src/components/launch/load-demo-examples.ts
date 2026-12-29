import type { DemoExampleSummary } from '@/core/demo/schema';
import { DEMO_EXAMPLES_ENDPOINT } from '@/lib/run-protocol';

export const DEMO_EXAMPLES_MESSAGES = {
  network: 'The examples could not be loaded. Check your connection.',
  unavailable: 'The examples could not be loaded.',
  invalid: 'The examples could not be loaded: the server sent an unexpected list.',
  empty: 'No examples are available yet.',
  noRecording: 'No recorded review yet. Run it live instead.',
} as const;

/**
 * Loads and validates the list; a list that did not load is empty, with the reason. What validates it holds the schemas
 * of a whole run, so it is loaded beside the list and does not keep the page waiting.
 */
export async function loadDemoExamples(
  signal: AbortSignal,
): Promise<{ examples: DemoExampleSummary[]; error: string | null }> {
  let response: Response;
  let schema: typeof import('@/core/demo/schema');
  try {
    [response, schema] = await Promise.all([
      fetch(DEMO_EXAMPLES_ENDPOINT, { headers: { Accept: 'application/json' }, signal }),
      import('@/core/demo/schema'),
    ]);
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
  const parsed = schema.DemoExampleSummarySchema.array().safeParse((data as { examples?: unknown } | null)?.examples);
  if (!parsed.success) return { examples: [], error: DEMO_EXAMPLES_MESSAGES.invalid };
  return { examples: parsed.data, error: null };
}
