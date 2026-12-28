import { describe, expect, it } from 'vitest';

import { visitorFailure, visitorRefusal } from '@/components/launch/visitor-errors';
import { SourceError } from '@/core/errors';

describe('visitorFailure', () => {
  it.each(['rate_limit', 'auth', 'not_found'] as const)('rewords a GitHub %s error that speaks to the server owner', (kind) => {
    const { code, message, retryable } = new SourceError(kind);
    expect(message).toContain('GITHUB_TOKEN');
    const failure = visitorFailure({ code, message, retryable });
    expect(failure?.message).toMatch(/GitHub/);
    expect(failure?.message).not.toContain('GITHUB_TOKEN');
    expect(failure).toMatchObject({ code, retryable });
  });

  it('leaves every other failure alone', () => {
    const failure = { code: 'source_not_found', message: 'Repository or pull request not found.', retryable: false };
    expect(visitorFailure(failure)).toBe(failure);
    expect(visitorFailure(null)).toBeNull();
    expect(visitorFailure({ code: null, message: 'Set GITHUB_TOKEN.', retryable: true })?.message).not.toContain('GITHUB_TOKEN');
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
