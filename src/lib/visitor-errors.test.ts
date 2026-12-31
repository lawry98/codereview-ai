import { describe, expect, it } from 'vitest';

import { visitorFailure, visitorRefusal } from '@/lib/visitor-errors';
import { SourceError } from '@/core/errors';
import { REVIEW_RUN_MESSAGES } from '@/lib/use-review-run';

describe('visitorFailure', () => {
  it.each(['rate_limit', 'auth', 'not_found'] as const)('rewords a GitHub %s error that speaks to the server owner', (kind) => {
    const { code, message, retryable } = new SourceError(kind);
    expect(message).toContain('GITHUB_TOKEN');
    const failure = visitorFailure({ code, message, retryable });
    expect(failure?.message).toMatch(/GitHub/);
    expect(failure?.message).not.toContain('GITHUB_TOKEN');
    expect(failure).toMatchObject({ code, retryable });
  });

  it('does not blame the address for a token that GitHub refuses', () => {
    const { code, message, retryable } = new SourceError('auth');
    expect(visitorFailure({ code, message, retryable })?.message).toBe(
      'GitHub refused this request. Try again later, or watch a recorded review.',
    );
  });

  it('leaves every other failure alone', () => {
    const failure = { code: 'source_not_found', message: 'Repository or pull request not found.', retryable: false };
    expect(visitorFailure(failure)).toBe(failure);
    expect(visitorFailure(null)).toBeNull();
    expect(visitorFailure({ code: null, message: 'Set GITHUB_TOKEN.', retryable: true })?.message).not.toContain('GITHUB_TOKEN');
  });
});

describe('a stream that breaks off', () => {
  it.each([
    [REVIEW_RUN_MESSAGES.incomplete, 'The connection was lost before the review finished. Please try again.'],
    [REVIEW_RUN_MESSAGES.connectionLost, 'The connection was lost before the review finished. Please try again.'],
    [`${REVIEW_RUN_MESSAGES.malformed}: bad event 3`, 'The server sent a reply that this page could not read. Please try again.'],
  ])('is told without the words of the protocol: %s', (message, words) => {
    expect(visitorFailure({ code: null, message, retryable: true })).toEqual({ code: null, message: words, retryable: true });
    expect(visitorRefusal(message)).toBe(words);
  });
});

describe('visitorRefusal', () => {
  it('drops the internal limit name and the machine date, and nothing else', () => {
    expect(
      visitorRefusal(
        'Free demo runs are used up: you have reached the daily limit of 100 free live runs shared by all visitors ' +
          '(global limit). They reset at midnight UTC (2026-01-02T00:00:00.000Z). Add your own API key.',
      ),
    ).toBe(
      'Free demo runs are used up: you have reached the daily limit of 100 free live runs shared by all visitors. ' +
        'They reset at midnight UTC. Add your own API key.',
    );
    const other = 'Daily limit reached (10 reviews per day). Please try again tomorrow.';
    expect(visitorRefusal(other)).toBe(other);
  });
});
