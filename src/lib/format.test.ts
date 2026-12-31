import { describe, expect, it } from 'vitest';

import {
  asSentence,
  capitalise,
  fileName,
  formatDate,
  formatDateTime,
  formatDuration,
  formatElapsed,
  formatLines,
  formatLocation,
  formatCost,
  formatNumber,
  formatShortLocation,
  formatUsage,
  pluralise,
  reportedBy,
  scoreBand,
  stopReasonNote,
  summaryText,
} from '@/lib/format';
import { multiAgentSummary } from '@/core/agent/multi-agent';

describe('summaryText', () => {
  /** The sentence as core writes it. */
  const summary = (merged: number, kept: number, dropped: number) =>
    multiAgentSummary({ simulated: true, specialists: 4, reported: 5, merged, kept, dropped });

  it.each([
    [0, 0, 0, ''],
    [0, 5, 0, '; the verifier kept 5'],
    [1, 0, 4, '; 1 merged as a duplicate; the verifier dropped 4'],
    [10, 3, 1, '; 10 merged as duplicates; the verifier kept 3 and dropped 1'],
  ])('leaves out what did not happen: %i merged, %i kept, %i dropped', (merged, kept, dropped, rest) => {
    expect(summaryText(summary(merged, kept, dropped))).toBe(
      `Simulated multi-agent review: 4 specialists reported 5 findings${rest}.`,
    );
  });

  it('leaves every other summary as the reviewer wrote it', () => {
    const own = 'Two problems:\n\n0 merged as duplicates; the verifier kept 0 and dropped 0.';
    expect(summaryText(own)).toBe(own);
  });
});

describe('counts and words', () => {
  it('groups digits and picks the plural', () => {
    expect(formatNumber(12_345)).toBe('12,345');
    expect(pluralise(1, 'finding')).toBe('1 finding');
    expect(pluralise(0, 'finding')).toBe('0 findings');
    expect(pluralise(1_200, 'token')).toBe('1,200 tokens');
    expect(pluralise(2, 'match', 'matches')).toBe('2 matches');
  });

  it('starts a sentence', () => {
    expect(capitalise("the run's time limit was reached.")).toBe("The run's time limit was reached.");
    expect(capitalise('empty file')).toBe('Empty file');
    expect(capitalise('no.')).toBe('No.');
    expect(capitalise('')).toBe('');
  });

  it('leaves a path or a name from the code at the start of a sentence as it is written', () => {
    for (const text of ['src/config.js reads it.', 'config.js reads it.', 'db.query is safe here.', 'parseId throws.', '`id` is a number.', 'f1 says the same.']) {
      expect(capitalise(text)).toBe(text);
    }
  });

  it('makes a sentence of a reason, whatever it starts and ends with', () => {
    expect(asSentence(' the time ran out ')).toBe('The time ran out.');
    expect(asSentence('Duplicate of f1 (same file)')).toBe('Duplicate of f1 (same file)');
    expect(asSentence('src/app.js mounts it')).toBe('src/app.js mounts it.');
    expect(reportedBy('Security')).toBe('Reported by the security specialist.');
  });
});

describe('locations', () => {
  it('writes file, line and range', () => {
    expect(formatLocation('src/a.ts', null, null)).toBe('src/a.ts');
    expect(formatLocation('src/a.ts', 3, null)).toBe('src/a.ts:3');
    expect(formatLocation('src/a.ts', 3, 3)).toBe('src/a.ts:3');
    expect(formatLocation('src/a.ts', 3, 7)).toBe('src/a.ts:3-7');
    expect(formatLines(3, null)).toBe('Line 3');
    expect(formatLines(23, 28)).toBe('Lines 23–28');
  });

  it('shortens a path to its file for a list row', () => {
    expect(formatShortLocation('src/middleware/auth.js', 23)).toBe('auth.js:23');
    expect(formatShortLocation('src/config.js', null)).toBe('config.js');
    expect(fileName('auth.js')).toBe('auth.js');
    expect(fileName('src/')).toBe('src');
    expect(fileName('')).toBe('');
  });
});

describe('time', () => {
  it('writes durations and a running clock', () => {
    expect(formatDuration(850)).toBe('850 ms');
    expect(formatDuration(2_300)).toBe('2.3 s');
    expect(formatDuration(61_000)).toBe('1m 1s');
    expect(formatDuration(74_300)).toBe('1m 14s');
    expect(formatDuration(-1)).toBe('n/a');
    expect(formatDuration(Number.NaN)).toBe('n/a');
    expect(formatElapsed(0)).toBe('0:00');
    expect(formatElapsed(42.9)).toBe('0:42');
    expect(formatElapsed(725)).toBe('12:05');
    expect(formatElapsed(3_723)).toBe('1:02:03');
    expect(formatElapsed(-5)).toBe('0:00');
  });

  it('writes dates in UTC wherever it runs', () => {
    expect(formatDate('2026-12-23T23:59:00.000Z')).toBe('23 Dec 2026');
    expect(formatDateTime('2026-12-20T09:30:00.000Z')).toBe('20 Dec 2026, 09:30 UTC');
    expect(formatDate('soon')).toBe('soon');
    expect(formatDateTime('soon')).toBe('soon');
  });
});

describe('runs', () => {
  it('writes token usage, with cached tokens only when there are any', () => {
    expect(formatUsage({ inputTokens: 12_345, outputTokens: 678 })).toBe('12,345 in, 678 out');
    expect(formatUsage({ inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4 })).toBe('1 in, 2 out, 7 cache');
  });

  it('rounds a cost to cents, and never to nothing', () => {
    expect([0.0371, 0.01, 1.5, 12.4, 1_234.5].map(formatCost)).toEqual([
      'About $0.04',
      'About $0.01',
      'About $1.50',
      'About $12.40',
      'About $1,234.50',
    ]);
    expect([0, 0.000_001, 0.0099].map(formatCost)).toEqual(['Under $0.01', 'Under $0.01', 'Under $0.01']);
  });

  it('names score bands at 8 and 5', () => {
    expect([10, 8, 7, 5, 4, 1].map(scoreBand)).toEqual(['Excellent', 'Excellent', 'Good', 'Good', 'Needs improvement', 'Needs improvement']);
  });

  it('explains why a run stopped, and only when it stopped early', () => {
    expect(stopReasonNote(undefined)).toBeNull();
    expect(stopReasonNote('finished')).toBeNull();
    expect(stopReasonNote('step_limit')).toBe(
      'Stopped early: the step limit was reached, so the review may be incomplete. Findings reported before the limit are kept.',
    );
    expect(stopReasonNote('no_tool_call')).toContain('replied without calling a tool');
    expect(stopReasonNote('constructor')).toBe('Stopped early (constructor), so the review may be incomplete.');
  });
});
