import type { HistoryItem } from '@/lib/account-protocol';

let last = 0;

/** One entry of the history as `/api/account/history` sends it: a finished review of a pull request from today. */
export function historyItem(change: Partial<HistoryItem> = {}): HistoryItem {
  last += 1;
  return {
    runId: `run${String(last).padStart(19, '0')}`,
    createdAt: '2026-12-29T09:00:00.000Z',
    expiresAt: '2027-01-28T09:00:00.000Z',
    target: { kind: 'github_pr', owner: 'acme', repo: 'projects-api', number: 418 },
    label: 'acme/projects-api#418',
    title: 'Rotate refresh tokens on every use',
    status: 'done',
    simulated: false,
    provider: 'anthropic',
    model: 'some-model',
    mode: 'single-agent',
    score: 4,
    stoppedEarly: false,
    critical: 0,
    warning: 0,
    info: 0,
    durationMs: 42_000,
    costUsd: 0.04,
    headSha: null,
    resolved: 0,
    dismissed: 0,
    linkAlive: true,
    ...change,
  };
}
