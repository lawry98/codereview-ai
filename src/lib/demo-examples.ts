import type { DemoExampleSummary } from '@/core/demo/schema';

/**
 * The name of a demo example, on every screen: its title without the closing "(TypeScript, Express)", because lists have
 * a column for the language. Client-safe: a type import only.
 */
export function exampleName(example: Pick<DemoExampleSummary, 'title'>): string {
  return example.title.replace(/\s*\([^()]*\)$/, '') || example.title;
}
