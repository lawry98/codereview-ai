import { describe, expect, it } from 'vitest';

import { exampleName } from '@/lib/demo-examples';

describe('exampleName', () => {
  it('drops the stack in brackets, which has its own column, and nothing else', () => {
    expect(exampleName({ title: 'Product search endpoint (TypeScript, Express, Postgres)' })).toBe(
      'Product search endpoint',
    );
    expect(exampleName({ title: 'Parse (nested) lists' })).toBe('Parse (nested) lists');
    expect(exampleName({ title: '(untitled)' })).toBe('(untitled)');
  });
});
