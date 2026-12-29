import { describe, expect, it } from 'vitest';

import { flaggedLine, sharedHeadlines } from '@/components/source/flagged-line';
import {
  MAX_SANDBOX_META_CHARS,
  MAX_SANDBOX_OUTPUT_CHARS,
  MAX_SANDBOX_TEST_CODE_CHARS,
  truncateText,
} from '@/components/source/proof-limits';
import * as events from '@/core/events';
import type { FindingView } from '@/lib/review-model';
import { reviewedSource } from '@/test/run-fixtures';

const view = (issue: string) => ({ finding: { issue } }) as FindingView;

describe('sharedHeadlines', () => {
  it('names the texts that more than one finding has', () => {
    expect([...sharedHeadlines([view('a'), view('b'), view('a'), view('a')])]).toEqual(['a']);
    expect(sharedHeadlines([view('a'), view('b')]).size).toBe(0);
  });

  it('goes by what the list shows: the title, or the text of a finding without one', () => {
    const titled = (title: string, issue: string) => ({ finding: { title, issue } }) as FindingView;
    expect([...sharedHeadlines([titled('A', 'one'), titled('A', 'two'), titled('B', 'x'), titled('C', 'x')])]).toEqual(['A']);
    expect([...sharedHeadlines([titled('a', 'one'), view('a')])]).toEqual(['a']);
  });
});

describe('flaggedLine', () => {
  const files = {
    kind: 'files',
    files: [{ path: 'a.js', previousPath: null, status: 'added', additions: 2, deletions: 0, patch: null, head: 'one\r\n  two();\r\n\n' }],
  } as const;

  it('is the line of the file or snippet the finding is about, without its indentation', () => {
    expect(flaggedLine(files, { file: 'a.js', line: 2 })).toBe('two();');
    const snippet = { kind: 'snippet', code: 'x\n\ty', language: 'python', improvedCode: null } as const;
    expect(flaggedLine(snippet, { file: null, line: 2 })).toBe('y');
  });

  it('is nothing without the text, the file, the line or anything on it', () => {
    expect(flaggedLine({ kind: 'none' }, { file: 'a.js', line: 1 })).toBeNull();
    expect(flaggedLine(files, { file: 'b.js', line: 1 })).toBeNull();
    expect(flaggedLine(files, { file: 'a.js', line: null })).toBeNull();
    expect(flaggedLine(files, { file: 'a.js', line: 3 })).toBeNull();
    expect(flaggedLine(files, { file: 'a.js', line: 99 })).toBeNull();
  });
});

describe('flaggedLine in the diff of a pull request', () => {
  const reviewed = reviewedSource();
  const target = { kind: 'github_pr', owner: 'acme', repo: 'projects-api', number: 42 } as const;
  const source = { kind: 'github', target, reviewed } as const;

  it('is the new line with that number, never a removed one', () => {
    expect(flaggedLine(source, { file: 'src/middleware/auth.js', line: 23 })).toBe('const payload = jwt.decode(token);');
    expect(flaggedLine(source, { file: 'src/routes/projects.js', line: 77 })).toBe('const id = parseId(req.params.id);');
  });

  it('is nothing where the page does not have the line', () => {
    expect(flaggedLine(source, { file: 'src/middleware/auth.js', line: 34 })).toBeNull();
    expect(flaggedLine(source, { file: 'package-lock.json', line: 1 })).toBeNull();
    expect(flaggedLine(source, { file: 'src/lib/session.js', line: 1 })).toBeNull();
    expect(flaggedLine(source, { file: 'src/other.js', line: 1 })).toBeNull();
    expect(flaggedLine({ ...source, reviewed: null }, { file: 'src/middleware/auth.js', line: 23 })).toBeNull();
  });
});

describe('proof limits', () => {
  it('are those of the event schema', () => {
    expect(MAX_SANDBOX_OUTPUT_CHARS).toBe(events.MAX_SANDBOX_OUTPUT_CHARS);
    expect(MAX_SANDBOX_TEST_CODE_CHARS).toBe(events.MAX_SANDBOX_TEST_CODE_CHARS);
    expect(MAX_SANDBOX_META_CHARS).toBe(events.MAX_SANDBOX_META_CHARS);
    for (const text of ['', 'abc', 'abcd', 'abcde']) expect(truncateText(text, 4)).toBe(events.truncateText(text, 4));
  });
});
