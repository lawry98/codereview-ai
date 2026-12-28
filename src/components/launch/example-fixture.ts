import type { DemoExampleSummary } from '@/core/demo/schema';

/** An example for tests: two planted bugs and a simulated multi-agent recording. Test files only. */
export function makeExample(overrides: Partial<DemoExampleSummary> = {}): DemoExampleSummary {
  return {
    slug: 'ts-sql-injection',
    title: 'Product search endpoint',
    summary: 'A search route that builds its query from the request.',
    languages: ['typescript'],
    categories: ['security', 'performance'],
    bugCount: 2,
    bugs: [
      {
        id: 'b1',
        file: 'src/routes/products.ts',
        startLine: 54,
        endLine: 56,
        category: 'security',
        severity: 'critical',
        title: 'SQL built by string concatenation',
        explanation: 'The search term is interpolated into the SQL text, so a crafted query can run arbitrary SQL.',
      },
      {
        id: 'b2',
        file: 'src/routes/products.ts',
        startLine: 53,
        endLine: 53,
        category: 'performance',
        severity: 'warning',
        title: 'Unbounded result set',
        explanation: 'No LIMIT: a broad search returns every row.',
      },
    ],
    recordingId: 'demo-ts-sql-injection',
    recordingSimulated: true,
    recordingMode: 'multi-agent',
    ...overrides,
  };
}
