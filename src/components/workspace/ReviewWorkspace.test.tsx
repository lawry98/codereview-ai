// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import ReviewWorkspace, { type ReviewWorkspaceProps } from '@/components/workspace/ReviewWorkspace';
import type { RunEvent } from '@/core/events';
import { buildReviewModel, modelFromAnalysis, runningSnippetModel, type ReviewModel } from '@/lib/review-model';
import '@/test/loaded-review';
import {
  done,
  failure,
  makeFinding,
  report,
  reviewedSource,
  richRun,
  RICH_FINDINGS,
  RICH_STAGES,
  singleRun,
  stampRun,
  titledFinding,
  verdict,
  type RichStage,
} from '@/test/run-fixtures';

const DEMO = { kind: 'demo', slug: 'js-jwt-decode' } as const;
const PR = { kind: 'github_pr', owner: 'acme', repo: 'projects-api', number: 42 } as const;

const finished = (events: RunEvent[] = richRun()) => buildReviewModel({ events, status: 'done', error: null });
const running = (stage: RichStage) => buildReviewModel({ events: richRun(stage), status: 'running', error: null });

function props(model: ReviewModel, overrides: Partial<ReviewWorkspaceProps> = {}): ReviewWorkspaceProps {
  return {
    model,
    title: 'acme/projects-api#42',
    target: PR,
    source: { kind: 'github', target: PR, reviewed: null },
    playback: 'live',
    shareId: null,
    actions: { newReview: { label: 'New review', onClick: () => {} } },
    ...overrides,
  };
}

const show = (model: ReviewModel, overrides?: Partial<ReviewWorkspaceProps>) =>
  render(<ReviewWorkspace {...props(model, overrides)} />);

const summary = () => screen.getByRole('complementary', { name: 'Review summary' });
const list = () => screen.getByRole('list', { name: 'Findings' });
/** The ids of the rows, top to bottom. */
const rows = () =>
  within(list())
    .getAllByRole('listitem')
    .map((row) => row.dataset.findingId);
const row = (id: string) => list().querySelector<HTMLElement>(`[data-finding-id="${id}"]`)!;
const selected = () => within(list()).getAllByRole('link').filter((link) => link.getAttribute('aria-current') === 'true').map((link) => link.getAttribute('href'));
/** The value beside a term of the run details. */
const detail = (term: string) => within(summary()).getByText(term, { selector: 'dt' }).nextElementSibling?.textContent;

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => vi.restoreAllMocks());

describe('a finished review', () => {
  it('lists the kept findings by severity, then file, then line, each as a link to its note', () => {
    show(finished());
    expect(rows()).toEqual(['f1', 'f8', 'f4', 'f2', 'f5', 'f7']);
    const first = within(row('f1')).getByRole('link');
    expect(first).toHaveAttribute('href', '#f1');
    expect(first).toHaveTextContent(/^Critical: requireUser reads.*auth\.js:23 Security Proven$/);
    expect(row('f8')).toHaveTextContent('config.js Best practice Verified');
    expect(row('f4')).toHaveTextContent('Fix failed');
    expect(row('f5')).toHaveTextContent('Not verified');
    expect(row('f1').dataset.severity).toBe('critical');
    expect(selected()).toEqual(['#f1']);
  });

  it('gives the result in figures, with the score as text', () => {
    show(finished());
    const figures = within(screen.getByRole('group', { name: 'Filter by severity' })).getAllByRole('button');
    expect(figures.map((button) => button.textContent)).toEqual([
      '1 critical, show only critical',
      '2 warnings, show only warning',
      '3 info, show only info',
    ]);
    expect(within(summary()).getByText(/overall score/)).toHaveTextContent('3/10 overall score');
    expect(within(summary()).getByText('6 findings')).toBeInTheDocument();
  });

  it('keeps merged and dropped findings out of the list, and says why they left', () => {
    show(finished());
    expect(rows()).not.toContain('f3');
    expect(rows()).not.toContain('f6');
    const leftOut = within(summary()).getByText('Left out').closest('details')!;
    expect(leftOut).not.toHaveAttribute('open');
    expect(leftOut).toHaveTextContent('1 dropped, 1 merged');
    const merged = leftOut.querySelector('[data-dropped-finding-id="f3"]')!;
    expect(merged).toHaveTextContent(/f3\s*Warning\s*src\/middleware\/auth\.js:24\s*Bug.*Merged into f1/);
    expect(merged).toHaveTextContent('Reported by the correctness specialist.');
    const dropped = leftOut.querySelector('[data-dropped-finding-id="f6"]')!;
    expect(dropped).toHaveTextContent('Dropped by verifier. src/app.js mounts requireApiKey in front of this router.');
    expect(dropped.querySelector('[data-verdict]')).toHaveAttribute('data-verdict', 'dropped');
  });

  it('has the facts of the run in its details, closed at first', () => {
    show(finished(), { saved: { kind: 'shared', createdAt: '2026-12-20T09:30:00.000Z', expiresAt: '2026-12-27T09:30:00.000Z' } });
    const details = within(summary()).getByText('Run details').closest('details')!;
    expect(details).not.toHaveAttribute('open');
    expect(details).toHaveTextContent('1m 14s, 16 steps');
    expect(['Provider', 'Model', 'Mode', 'Duration', 'Steps', 'Ended'].map(detail)).toEqual([
      'Anthropic',
      'claude-opus-5-5',
      'Multi-agent',
      '1m 14s',
      '16',
      'Finished',
    ]);
    expect(['Reported', 'Merged', 'Dropped', 'Kept'].map(detail)).toEqual(['8', '1', '1', '6']);
    expect(detail('Tokens')).toContain('84,210 in');
    expect(detail('Proofs')).toBe('Run in a Docker sandbox.');
    expect(detail('Score')).toBe('3 of 10, needs improvement');
    expect(detail('Recorded')).toBe('20 Dec 2026, 09:30 UTC');
    expect(detail('Link expires')).toBe('27 Dec 2026');
  });

  it('says what the run cost, beside the tokens, only when that is known', () => {
    const { unmount } = show(finished(singleRun({ costUsd: 0.0371 })));
    expect(detail('Cost')).toBe('About $0.04 at list price');
    const terms = [...summary().querySelectorAll('dt')].map((term) => term.textContent);
    expect(terms.indexOf('Cost')).toBe(terms.indexOf('Tokens') + 1);
    // It is no figure of the result, and not worth a word before the details are opened.
    expect(within(summary()).getByText('Run details').closest('summary')).not.toHaveTextContent('$');
    unmount();
    const under = show(finished(singleRun({ costUsd: 0.0004 })));
    expect(detail('Cost')).toBe('Under $0.01 at list price');
    under.unmount();
    show(finished(singleRun()));
    expect(within(summary()).queryByText('Cost')).not.toBeInTheDocument();
  });

  it('says that a run was not saved, in place of a link', () => {
    const { unmount } = show(finished(singleRun()), { notSaved: true });
    expect(detail('Link')).toBe('Not saved. This review is only in this tab.');
    expect(within(summary()).queryByRole('button', { name: 'Copy link' })).not.toBeInTheDocument();
    unmount();
    show(finished(singleRun()), { shareId: 'AbCdEfGhIjKlMnOpQrStUv' });
    expect(within(summary()).queryByText('Link')).not.toBeInTheDocument();
  });

  it('names a finding by its title in the list and in "Left out", and by its issue without one', () => {
    const titled = titledFinding();
    const dropped = titledFinding({ id: 'f2', title: 'Sessions never end', issue: 'The cookie has no expiry.', line: 40, endLine: null });
    const plain = makeFinding({ id: 'f3', issue: 'The limit is not checked.' });
    show(
      finished(
        stampRun([
          ...[titled, dropped, plain].flatMap((finding, index) => report('step-1', `c${index}`, finding)),
          verdict('f2', 'dropped', 'The cookie is a session cookie.', 'verify'),
          done({ findingCount: 2 }),
        ]),
      ),
    );
    expect(within(row('f1')).getByRole('link')).toHaveTextContent(/^Critical: Token signatures are never checked auth\.js:23/);
    expect(row('f1')).not.toHaveTextContent(titled.issue);
    expect(row('f3')).toHaveTextContent('The limit is not checked.');
    const leftOut = summary().querySelector('[data-dropped-finding-id="f2"]')!;
    expect(leftOut).toHaveTextContent('Sessions never end');
    expect(leftOut).not.toHaveTextContent('The cookie has no expiry.');
  });

  it('shows the flagged line of findings with the same title, whatever their issues say', () => {
    const at = (id: string, line: number, issue: string) =>
      titledFinding({ id, title: 'Hard-coded secret', file: 'src/keys.js', line, endLine: null, issue });
    show(
      finished(
        stampRun([
          ...[at('f1', 1, 'The API key is in the code.'), at('f2', 2, 'The database password is in the code.')].flatMap(
            (finding, index) => report('step-1', `c${index}`, finding),
          ),
          done({ findingCount: 2 }),
        ]),
      ),
      {
        source: {
          kind: 'files',
          files: [
            {
              path: 'src/keys.js',
              previousPath: null,
              status: 'added',
              additions: 2,
              deletions: 0,
              patch: null,
              head: "const key = 'k-1';\nconst password = 'p-1';\n",
            },
          ],
        },
      },
    );
    expect(within(row('f1')).getByText("const key = 'k-1';")).toBeInTheDocument();
    expect(within(row('f2')).getByText("const password = 'p-1';")).toBeInTheDocument();
  });

  it('shows more of the path only for rows that would look the same', () => {
    const at = (id: string, file: string, line = 12) =>
      titledFinding({ id, title: 'The limit is not checked', file, line, endLine: null });
    show(
      finished(
        stampRun([
          ...[at('f1', 'src/api/index.ts'), at('f2', 'src/web/index.ts'), at('f3', 'src/cli/index.ts', 40)].flatMap(
            (finding, index) => report('step-1', `c${index}`, finding),
          ),
          done({ findingCount: 3 }),
        ]),
      ),
    );
    const place = (id: string) => row(id).querySelector('code')?.textContent;
    expect(['f1', 'f2', 'f3'].map(place)).toEqual(['api/index.ts:12', 'web/index.ts:12', 'index.ts:40']);
  });

  it('says when no sandbox was available, and leaves verification out of a single-agent run', () => {
    const { unmount } = show(finished(stampRun([...RICH_STAGES.review, done({ mode: 'multi-agent', sandbox: 'off' })])));
    expect(detail('Proofs')).toBe('Proofs did not run: no sandbox was available.');
    expect(document.querySelector('[data-proof-status], [data-proof-phase]')).toBeNull();
    unmount();
    show(finished(singleRun()));
    expect(detail('Mode')).toBe('Single agent');
    for (const term of ['Proofs', 'Merged', 'Dropped']) {
      expect(within(summary()).queryByText(term, { selector: 'dt' })).not.toBeInTheDocument();
    }
    expect(screen.queryByRole('button', { name: 'Status' })).not.toBeInTheDocument();
    expect(row('f1').querySelector('[data-verdict]')).toBeNull();
  });

  it('says "Simulated" once, with the reason, and not at all for a real provider', () => {
    const simulated = finished(singleRun({ simulated: true, provider: 'mock', model: 'mock-1' }));
    const { unmount } = show(simulated);
    expect(screen.getAllByText(/Simulated/)).toHaveLength(1);
    expect(screen.getByText(/No AI provider is set up on this server/)).toBeInTheDocument();
    unmount();
    const saved = show(simulated, { playback: 'saved' });
    expect(screen.getByText(/Recorded with the built-in Mock provider/)).toBeInTheDocument();
    saved.unmount();
    show(finished());
    expect(screen.queryByText(/Simulated/)).not.toBeInTheDocument();
  });

  it('names the target once: as the title, or under the title of a demo', () => {
    const { unmount } = show(finished());
    expect(screen.getAllByText('acme/projects-api#42')).toHaveLength(1);
    expect(screen.getByRole('link', { name: /^Open pull request/ })).toHaveAttribute(
      'href',
      'https://github.com/acme/projects-api/pull/42',
    );
    unmount();
    show(finished(), { title: 'Require sign-in', target: DEMO, source: { kind: 'files-loading' } });
    expect(screen.getByRole('heading', { level: 1, name: 'Require sign-in' })).toHaveAttribute('tabindex', '-1');
    expect(screen.getByText('demo/js-jwt-decode')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /GitHub/ })).not.toBeInTheDocument();
  });

  it('has the title of the pull request under its number, as text', () => {
    const title = 'Page the list of projects <b>now</b>';
    const reviewed = { ...reviewedSource(), title };
    const { unmount } = show(finished(), { source: { kind: 'github', target: PR, reviewed } });
    const heading = screen.getByRole('heading', { level: 1, name: 'acme/projects-api#42' });
    expect(heading.nextElementSibling).toHaveTextContent(title);
    expect(document.querySelector('header b')).toBeNull();
    unmount();
    show(finished(), { source: { kind: 'github', target: PR, reviewed: { ...reviewed, title: null } } });
    expect(document.querySelector('[data-pull-request-title]')).toBeNull();
  });

  it('shows untrusted text as text', () => {
    const hostile = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
    const finding = makeFinding({ id: 'f1', issue: hostile, suggestion: hostile, file: hostile, line: 3 });
    const { container } = show(finished(stampRun([{ type: 'finding', finding }, done({ summary: hostile, findingCount: 1 })])), {
      title: hostile,
    });
    expect(container.querySelector('img, script')).toBeNull();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(hostile);
    expect(row('f1')).toHaveTextContent(hostile);
  });
});

describe('server-rendered HTML', () => {
  it('holds the result, the list and the notes before any JavaScript runs', () => {
    const html = renderToString(
      <ReviewWorkspace
        {...props(finished(), {
          playback: 'saved',
          saved: { kind: 'demo', createdAt: '2026-12-23T09:30:00.000Z', expiresAt: null },
          actions: { newReview: { label: 'Review your own code', href: '/' }, onReplay: () => {} },
        })}
      />,
    );
    const page = document.createElement('div');
    page.innerHTML = html;
    expect(page.querySelector('h1')).toHaveTextContent('acme/projects-api#42');
    expect(page).toHaveTextContent('Demo recording, 23 Dec 2026');
    expect(page).toHaveTextContent('so every project route can be used as any user');
    expect([...page.querySelectorAll('ul[aria-label="Findings"] a')].map((link) => link.getAttribute('href'))).toEqual(
      ['#f1', '#f8', '#f4', '#f2', '#f5', '#f7'],
    );
    // Every row's link has its note to go to, and every dropped finding its place in "Left out".
    for (const id of ['f1', 'f8', 'f4', 'f2', 'f5', 'f7', 'f3', 'f6']) {
      expect(page.querySelectorAll(`[id="${id}"]`), id).toHaveLength(1);
    }
    expect(page).toHaveTextContent(RICH_FINDINGS.f1.suggestion);
    expect(page.querySelector('a[href="/"]')).toHaveTextContent('Review your own code');
  });
});

describe('a running review', () => {
  const live = (stage: RichStage, overrides?: Partial<ReviewWorkspaceProps>) => show(running(stage), overrides);
  const status = () => screen.getByRole('region', { name: 'Run status' });

  it('starts with the phase alone, and says where findings will appear', () => {
    live('source', { startedAt: Date.now() - 42_000, actions: { newReview: { label: 'New review' }, onStop: () => {} } });
    expect(status()).toHaveTextContent(/^Starting\s*Elapsed 0:42$/);
    expect(screen.getByText('Findings appear here as they are reported.')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Filter by severity' })).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Findings' })).not.toBeInTheDocument();
  });

  it('shows one line per reviewer and what comes next, and findings as "Not checked yet"', () => {
    show(buildReviewModel({ events: richRun('review').slice(0, -8), status: 'running', error: null }));
    expect(status()).toHaveTextContent('Reviewing');
    const lines = within(within(status()).getByRole('list', { name: 'Reviewers' })).getAllByRole('listitem');
    expect(lines.map((line) => line.dataset.reviewer)).toEqual(['security', 'correctness', 'performance', 'maintainability']);
    expect(lines[0]).toHaveTextContent(/^Security.*2 findings$/);
    expect(status()).toHaveTextContent('Next: merge duplicates, verify each finding, run proofs if a sandbox is available.');
    expect(screen.getByText('8 so far')).toBeInTheDocument();
    expect(row('f1')).toHaveTextContent('Not checked yet');
    expect(screen.queryByRole('button', { name: /^Status/ })).not.toBeInTheDocument();
    expect(screen.queryByText('Run details')).not.toBeInTheDocument();
    expect(screen.queryByText(/overall score/)).not.toBeInTheDocument();
  });

  it('folds the reviewers into one line once they are done', () => {
    live('verify');
    expect(status()).toHaveTextContent('Verifying 7 findings');
    expect(status()).toHaveTextContent('4 specialists finished, 8 findings');
    expect(within(status()).queryByRole('list')).not.toBeInTheDocument();
    expect(screen.getByText('6 findings')).toBeInTheDocument();
  });

  it('calls a replay a replay: its speed instead of a clock, and a way to the end', async () => {
    const onSkip = vi.fn();
    live('review', {
      playback: 'replay',
      replaySpeed: 2,
      startedAt: 1,
      shareId: 'demo-x',
      actions: { newReview: { label: 'New review' }, onSkip, onReplay: () => {} },
    });
    expect(status()).toHaveTextContent('Replaying a recording');
    expect(status()).toHaveTextContent('at 2x speed');
    expect(screen.queryByRole('timer')).not.toBeInTheDocument();
    for (const name of ['Stop', 'Replay', 'Copy link']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    await userEvent.click(screen.getByRole('button', { name: 'Skip to results' }));
    expect(onSkip).toHaveBeenCalledTimes(1);
  });

  it('is not a live region: only the announcer is', () => {
    const { container } = live('review');
    expect(container.querySelectorAll('[aria-live], [role="status"], [role="alert"]')).toHaveLength(1);
  });
});

describe('how a review ends', () => {
  const again = (onRunAgain = vi.fn()) => ({ newReview: { label: 'New review' }, onRunAgain });

  it('nothing found: the summary, zeros as text, and one plain sentence', () => {
    show(finished(stampRun([...RICH_STAGES.source, done({ findingCount: 0, overallScore: 9, summary: 'Small and tidy.' })])));
    expect(screen.getByText('Small and tidy.')).toBeInTheDocument();
    expect(screen.getByText('No issues found.')).toBeInTheDocument();
    const figures = screen.getByRole('group', { name: 'Filter by severity' });
    expect(within(figures).queryByRole('button')).not.toBeInTheDocument();
    expect(figures).toHaveTextContent('0 critical0 warnings0 info');
    expect(screen.queryByRole('list', { name: 'Findings' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Category' })).not.toBeInTheDocument();
  });

  it('nothing kept: "Left out" and the filters stay', () => {
    const { f1, f6 } = RICH_FINDINGS;
    const events = stampRun([
      ...RICH_STAGES.review,
      ...Object.keys(RICH_FINDINGS).map((findingId) => ({
        type: 'verdict' as const, findingId, decision: 'dropped' as const, reason: 'Not a problem.', stage: 'verify' as const,
      })),
      done({ mode: 'multi-agent', findingCount: 0 }),
    ]);
    show(finished(events));
    expect(screen.getByText('No issues found.')).toBeInTheDocument();
    expect(screen.getByText('8 dropped')).toBeInTheDocument();
    expect(summary().querySelectorAll(`[data-dropped-finding-id="${f1.id}"], [data-dropped-finding-id="${f6.id}"]`)).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Status' })).toBeInTheDocument();
  });

  it('stopped by a limit: says so, keeps the findings, and is no alert', () => {
    show(finished(singleRun({ stopReason: 'step_limit' })));
    expect(
      screen.getByText(
        'Stopped early: the step limit was reached, so the review may be incomplete. Findings reported before the limit are kept.',
      ),
    ).toBeInTheDocument();
    expect(rows()).toEqual(['f1', 'f4']);
    expect(detail('Ended')).toBe('Step limit reached');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('stopped by a limit with nothing found: does not claim that there is nothing', () => {
    show(finished(stampRun([...RICH_STAGES.source, done({ findingCount: 0, stopReason: 'token_limit' })])));
    expect(screen.getByText('No issues were reported before it stopped.')).toBeInTheDocument();
    expect(screen.queryByText('No issues found.')).not.toBeInTheDocument();
  });

  it('failed: one alert with the reason and the code, one Run again, and what was found', async () => {
    const actions = again();
    const events = stampRun([...RICH_STAGES.source, ...RICH_STAGES.review, failure()]);
    show(buildReviewModel({ events, status: 'error', error: null }), { actions });
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Review failed');
    expect(alert).toHaveTextContent('The AI provider did not answer in time.');
    expect(alert).toHaveTextContent('provider_error');
    expect(screen.getByRole('heading', { level: 2, name: 'Found before it stopped' })).toBeInTheDocument();
    expect(rows()).toHaveLength(8);
    await userEvent.click(screen.getByRole('button', { name: 'Run again' })); // exactly one of them
    expect(actions.onRunAgain).toHaveBeenCalledTimes(1);
  });

  it('failed for good: no Run again', () => {
    const events = stampRun([failure({ retryable: false, code: 'bad_request' })]);
    show(buildReviewModel({ events, status: 'error', error: null }), { actions: again() });
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Run again' })).not.toBeInTheDocument();
    expect(screen.getByText('No findings were reported before it stopped.')).toBeInTheDocument();
  });

  it('interrupted: the alert has the page’s message', () => {
    show(buildReviewModel({ events: richRun('review'), status: 'error', error: 'The connection was lost.' }), { actions: again() });
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent('Review interruptedThe connection was lost.');
    expect(screen.getByRole('button', { name: 'Run again' })).toBeInTheDocument();
    expect(row('f1')).toHaveTextContent('Not verified');
  });

  it('stopped by the visitor: a sentence, not an alert', () => {
    show(buildReviewModel({ events: richRun('review'), status: 'idle', error: null }), { actions: again() });
    expect(screen.getByText('This review was stopped before it finished. There is no final result.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Run again' })).toBeInTheDocument();
    expect(rows()).toHaveLength(8);
  });
});

describe('a snippet', () => {
  const CODE = 'const a = 1;\nvar b = a;\n';
  const source = (improvedCode: string | null) => ({ kind: 'snippet' as const, code: CODE, language: 'typescript' as const, improvedCode });
  const analysis = {
    summary: 'One small thing.',
    overallScore: 8,
    improvedCode: 'const a = 1;\nconst b = a;\n',
    findings: [
      makeFinding({ id: 'f1', file: null, line: 2, severity: 'info', category: 'best_practice', issue: 'Prefer const' }),
      makeFinding({ id: 'f2', file: null, line: null, severity: 'warning', issue: 'No tests' }),
    ],
    simulated: false,
    provider: 'anthropic' as const,
    model: 'claude-opus-5-5',
  };

  it('has the code, its language and the improved version, but no Activity and no file filter', async () => {
    const user = userEvent.setup();
    const onEditCode = vi.fn();
    show(modelFromAnalysis(analysis), {
      title: 'Pasted code',
      target: null,
      source: source(analysis.improvedCode),
      actions: { newReview: { label: 'New review' }, onEditCode },
    });
    expect(screen.getByText('TypeScript')).toBeInTheDocument();
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Your code', 'Improved version']);
    expect(screen.getByText('2 lines')).toBeInTheDocument();
    expect(rows()).toEqual(['f2', 'f1']);
    expect(row('f1')).toHaveTextContent('Line 2 Best practice');
    expect(screen.queryByRole('button', { name: 'File' })).not.toBeInTheDocument();
    expect(detail('Provider')).toBe('Anthropic');
    expect(detail('Model')).toBe('claude-opus-5-5');
    await user.click(screen.getByRole('button', { name: 'Edit code' }));
    expect(onEditCode).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('tab', { name: 'Improved version' }));
    await waitFor(() => expect(screen.getByRole('tabpanel')).toHaveTextContent('const b = a;'));
  });

  it('counts the time while it is reviewed, and has no improved version yet', () => {
    show(runningSnippetModel(), { title: 'Pasted code', target: null, source: source(null), startedAt: Date.now() - 5_000 });
    expect(screen.getByRole('region', { name: 'Run status' })).toHaveTextContent('Reviewing your code');
    expect(screen.getByRole('timer')).toHaveTextContent('0:05');
    expect(screen.getByText('Findings appear here when the review is done.')).toBeInTheDocument();
    expect(screen.getAllByRole('tab')).toHaveLength(1);
  });
});

describe('filters', () => {
  const user = () => userEvent.setup();
  /** Opens a menu, ticks `names`, and closes it. */
  async function choose(menu: string, ...names: (string | RegExp)[]) {
    const events = user();
    await events.click(screen.getByRole('button', { name: new RegExp(`^${menu}`) }));
    for (const name of names) await events.click(await screen.findByRole('menuitemcheckbox', { name }));
    await events.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
  }

  it('severity: the figures switch it, several at once, and none means all', async () => {
    show(finished());
    const events = user();
    const info = screen.getByRole('button', { name: /show only info/ });
    await events.click(info);
    expect(info).toHaveAttribute('aria-pressed', 'true');
    expect(rows()).toEqual(['f2', 'f5', 'f7']);
    expect(screen.getByText('3 shown')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('3 findings shown');
    await events.click(screen.getByRole('button', { name: /show only critical/ }));
    expect(rows()).toEqual(['f1', 'f2', 'f5', 'f7']);
    // Its own filter does not change its counts.
    expect(screen.getByRole('button', { name: /show only warning/ })).toHaveTextContent('2');
    await events.click(info);
    await events.click(screen.getByRole('button', { name: /show only critical/ }));
    expect(rows()).toHaveLength(6);
    expect(screen.getByText('6 findings')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('All findings shown');
  });

  it('category: every category with its count, zeros included', async () => {
    show(finished());
    const events = user();
    await events.click(screen.getByRole('button', { name: 'Category' }));
    const items = await screen.findAllByRole('menuitemcheckbox');
    expect(items.map((item) => item.textContent)).toEqual([
      'Bug 1', 'Security 2', 'Performance 1', 'Best practice 1', 'Refactoring 1',
    ]);
    await events.click(items[1]);
    expect(rows()).toEqual(['f1', 'f2']); // the menu stays open while the list follows
    expect(items[1]).toHaveAttribute('aria-checked', 'true');
    await events.keyboard('{Escape}');
    expect(await screen.findByRole('button', { name: /^Category/ })).toHaveAccessibleName('Category 1 selected');
    expect(screen.getByRole('button', { name: /show only critical/ })).toHaveTextContent('1');
    // None of the two warnings is about security, but they are still in the result, and so is its score.
    expect(screen.getByRole('button', { name: /show only warning/ })).toHaveTextContent(/^2 warnings/);
    expect(screen.getByText('2 shown')).toBeInTheDocument();
  });

  it('file and status narrow it further, and a merged or dropped finding comes in only when asked for', async () => {
    show(finished());
    await choose('File', /src\/routes\/projects\.js/);
    expect(rows()).toEqual(['f4', 'f5', 'f7']);
    await choose('Status', /^Verified/);
    expect(rows()).toEqual(['f4', 'f7']);
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(rows()).toHaveLength(6);

    await choose('Status', /Dropped by verifier/, /Merged/);
    expect(rows()).toEqual(['f3', 'f6']);
    expect(row('f3')).toHaveTextContent('Merged into f1');
    expect(document.querySelectorAll('#f6')).toHaveLength(1);
    expect(screen.getByRole('region', { name: 'Source' }).querySelector('#f6')).not.toBeNull();
  });

  it('selects the first row when it hides the selection, and keeps a selection it does not hide', async () => {
    show(finished());
    await userEvent.click(within(row('f7')).getByRole('link'));
    await userEvent.click(screen.getByRole('button', { name: /show only info/ }));
    expect(selected()).toEqual(['#f7']);
    await choose('Category', 'Security 1');
    expect(selected()).toEqual(['#f2']);
    expect(window.location.hash).toBe('#f2');
  });

  it('says when nothing matches, and gets back from there with focus in the list', async () => {
    show(finished());
    await choose('Category', 'Bug 1');
    await userEvent.click(screen.getByRole('button', { name: /show only warning/ }));
    await choose('Status', 'Not verified 0');
    expect(screen.getByText('No findings match these filters.')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Findings' })).not.toBeInTheDocument();
    expect(screen.queryByText('No issues found.')).not.toBeInTheDocument();
    await userEvent.click(screen.getAllByRole('button', { name: 'Clear filters' })[1]);
    expect(rows()).toHaveLength(6);
    expect(list()).toContainElement(document.activeElement as HTMLElement);
  });

  it('narrows the notes in the pane as well, and stores nothing', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    show(finished());
    const pane = screen.getByRole('region', { name: 'Source' });
    expect(pane.querySelectorAll('[id="f4"]')).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: /show only critical/ }));
    expect(pane.querySelectorAll('[id="f4"]')).toHaveLength(0);
    expect(pane.querySelectorAll('[id="f1"]')).toHaveLength(1);
    expect(setItem).not.toHaveBeenCalled();
  });
});

describe('the tool row', () => {
  it('has the way out on the left, and Stop as the last button while a run goes on', async () => {
    const onStop = vi.fn();
    const onClick = vi.fn();
    show(running('review'), { actions: { newReview: { label: 'New review', onClick }, onStop } });
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(onStop).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('button', { name: 'New review' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('offers Replay, Run again and Copy link when there is something to offer', () => {
    const { rerender } = show(finished(), {
      shareId: 'abc',
      actions: { newReview: { label: 'Review your own code', href: '/' }, onReplay: () => {}, onRunAgain: () => {} },
    });
    for (const name of ['Replay', 'Run again', 'Copy link']) expect(screen.getByRole('button', { name })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Review your own code' })).toHaveAttribute('href', '/');
    rerender(<ReviewWorkspace {...props(finished())} />);
    for (const name of ['Replay', 'Run again', 'Copy link']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
  });

  it('starts over without the old filters and selection', async () => {
    const onReplay = vi.fn();
    show(finished(), { playback: 'saved', actions: { newReview: { label: 'New review' }, onReplay } });
    await userEvent.click(screen.getByRole('button', { name: /show only info/ }));
    expect(window.location.hash).toBe('#f2');
    await userEvent.click(screen.getByRole('button', { name: 'Replay' }));
    expect(onReplay).toHaveBeenCalledTimes(1);
    expect(window.location.hash).toBe('');
    expect(rows()).toHaveLength(6);
  });

  it('gives focus to the title when the button that had it goes away, and only then', async () => {
    const view = show(running('review'), { actions: { newReview: { label: 'New review' }, onStop: () => {} } });
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }));
    view.rerender(<ReviewWorkspace {...props(buildReviewModel({ events: richRun('review'), status: 'idle', error: null }))} />);
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
    view.unmount();

    const untouched = show(running('review'));
    untouched.rerender(<ReviewWorkspace {...props(finished())} />);
    expect(document.body).toHaveFocus();
  });
});

describe('the bar on small screens', () => {
  it('walks the findings in list order, stops at both ends, and says where it went', async () => {
    show(finished());
    const bar = screen.getByRole('navigation', { name: 'Findings' });
    const [previous, next] = within(bar).getAllByRole('button');
    expect(bar).toHaveTextContent('1 of 6');
    expect(previous).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(previous);
    expect(selected()).toEqual(['#f1']);
    await userEvent.click(next);
    expect(selected()).toEqual(['#f8']);
    expect(next).toHaveFocus();
    expect(screen.getByRole('status')).toHaveTextContent('2 of 6, Warning, config.js');
    for (let index = 0; index < 5; index += 1) await userEvent.click(next);
    expect(bar).toHaveTextContent('6 of 6');
    expect(next).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(within(bar).getByRole('link', { name: 'List' }));
    expect(within(row('f7')).getByRole('link')).toHaveFocus();
    expect(window.location.hash).toBe('#f7');
  });
});
