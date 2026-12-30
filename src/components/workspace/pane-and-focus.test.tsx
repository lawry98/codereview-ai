// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import ReviewWorkspace, { type ReviewWorkspaceProps } from '@/components/workspace/ReviewWorkspace';
import type { RunEvent, RunEventInput } from '@/core/events';
import { DESKTOP_QUERY } from '@/hooks/use-media-query';
import { buildReviewModel } from '@/lib/review-model';
import '@/test/loaded-review';
import { done, makeFinding, report, richRun, RICH_STAGES, stampRun, step } from '@/test/run-fixtures';

const PR = { kind: 'github_pr', owner: 'acme', repo: 'projects-api', number: 42 } as const;
const HEAD = 'const a = 1;\nconst b = 2;\nconst c = 3;\nconst d = 4;\n';
const FILES = {
  kind: 'files',
  files: [
    {
      path: 'src/app.js', previousPath: null, status: 'added', additions: 4, deletions: 0, head: HEAD,
      patch: '@@ -0,0 +1,4 @@\n+const a = 1;\n+const b = 2;\n+const c = 3;\n+const d = 4;',
    },
  ],
} as const satisfies ReviewWorkspaceProps['source'];

function workspace(events: RunEvent[], status: 'running' | 'done', overrides: Partial<ReviewWorkspaceProps> = {}) {
  return (
    <ReviewWorkspace
      model={buildReviewModel({ events, status, error: null })}
      title="acme/projects-api#42"
      target={PR}
      source={{ kind: 'github', target: PR, reviewed: null }}
      playback="live"
      shareId={null}
      actions={{ newReview: { label: 'New review' } }}
      {...overrides}
    />
  );
}

const activeTab = () => screen.getByRole('tab', { selected: true }).textContent;
const list = () => screen.getByRole('list', { name: 'Findings' });
const link = (id: string) => list().querySelector<HTMLElement>(`[data-finding-id="${id}"] a`)!;
const pane = () => screen.getByRole('region', { name: 'Source' });

/** Beside each other from 1024px on. jsdom has no layout, so the answer is given here. */
function wide(matches: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: matches && query === DESKTOP_QUERY,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
}

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the tab a review opens on', () => {
  const nothingYet = stampRun([...RICH_STAGES.source, step('s1', 'Security: step 1', 'review', 'security')]);
  const firstFinding = richRun('review');

  it('is Activity for a live GitHub review, until the first finding lands', () => {
    const { rerender } = render(workspace(nothingYet, 'running'));
    expect(activeTab()).toBe('Activity');
    rerender(workspace(firstFinding, 'running'));
    expect(activeTab()).toBe('Findings by file');
  });

  it('stays where the visitor put it', async () => {
    const user = userEvent.setup();
    const { rerender } = render(workspace(nothingYet, 'running'));
    await user.click(screen.getByRole('tab', { name: 'Findings by file' }));
    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    rerender(workspace(firstFinding, 'running'));
    expect(activeTab()).toBe('Activity');
  });

  it('stays on Activity for a visitor who pressed the tab that was open already', async () => {
    const user = userEvent.setup();
    const { rerender } = render(workspace(nothingYet, 'running'));
    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    rerender(workspace(firstFinding, 'running'));
    expect(activeTab()).toBe('Activity');
  });

  it('stays on Activity for a visitor who is using it', async () => {
    const user = userEvent.setup();
    const { rerender } = render(workspace(nothingYet, 'running'));
    await user.click(await screen.findByRole('button', { name: /^Security/ }));
    rerender(workspace(firstFinding, 'running'));
    expect(activeTab()).toBe('Activity');
  });

  it('does not move to an empty pane when the review ends without a finding', () => {
    const { rerender } = render(workspace(nothingYet, 'running'));
    rerender(workspace(stampRun([...RICH_STAGES.source, done({ findingCount: 0 })]), 'done'));
    expect(activeTab()).toBe('Activity');
  });

  it('is the source where there is code to see, and for a review that was over when the page opened', () => {
    const { unmount } = render(workspace(nothingYet, 'running', { source: FILES }));
    expect(activeTab()).toBe('Changes');
    unmount();
    render(workspace(stampRun([...RICH_STAGES.source, done({ findingCount: 0 })]), 'done', { playback: 'saved' }));
    expect(activeTab()).toBe('Findings by file');
  });
});

describe('a tab that is opened far down the page', () => {
  /** The pane starts at 900px of the page, under a header that jsdom gives no height. */
  function scrolledTo(y: number) {
    let scrollY = y;
    vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => scrollY);
    vi.spyOn(window, 'scrollTo').mockImplementation(((_x: number, top: number) => {
      scrollY = top;
    }) as typeof window.scrollTo);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return { top: 900 - scrollY, bottom: 900 - scrollY, height: 0 } as DOMRect;
    });
    return { get: () => scrollY, set: (next: number) => void (scrollY = next) };
  }

  it('starts at its first row in one column, wherever the page was, and gives each tab its place back', async () => {
    wide(false);
    const user = userEvent.setup();
    render(workspace(richRun(), 'done', { playback: 'saved' }));
    const window_ = scrolledTo(2_600);
    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    expect(window_.get()).toBe(900);
    window_.set(1_500);
    await user.click(screen.getByRole('tab', { name: 'Findings by file' }));
    expect(window_.get()).toBe(2_600);
    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    expect(window_.get()).toBe(1_500);
  });

  it('has its content in the page before the page goes back to its place, or it would be too short for that', async () => {
    const user = userEvent.setup();
    render(workspace(richRun(), 'done', { playback: 'saved' }));
    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    await screen.findByRole('list', { name: 'Run steps' });
    const window_ = scrolledTo(1_500);
    await user.click(screen.getByRole('tab', { name: 'Findings by file' }));
    const steps = vi.fn();
    vi.spyOn(window, 'scrollTo').mockImplementation(() => steps(screen.queryByRole('list', { name: 'Run steps' })));
    window_.set(200);
    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    expect(steps).toHaveBeenCalledExactlyOnceWith(expect.any(HTMLElement));
  });

  it('comes into view in one column when the bar with the tabs stands low in the window', async () => {
    wide(false);
    const user = userEvent.setup();
    render(workspace(richRun(), 'done', { playback: 'saved' }));
    const window_ = scrolledTo(300);
    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    expect(window_.get()).toBe(900);
  });

  it('leaves the page alone when the first finding changes the tab by itself', () => {
    wide(false);
    const { rerender } = render(workspace(stampRun(RICH_STAGES.source), 'running'));
    const window_ = scrolledTo(300);
    rerender(workspace(richRun('review'), 'running'));
    expect(activeTab()).toBe('Findings by file');
    expect(window_.get()).toBe(300);
  });
});

describe('the bars of the sheet', () => {
  it('tell it how tall the first one is, so the filters stick below it also when larger text gives it two lines', () => {
    let resized: () => void = () => undefined;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resized = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(73);
    render(workspace(richRun(), 'done'));
    resized();
    expect(screen.getByRole('complementary').style.getPropertyValue('--tools-h')).toBe('73px');
  });
});

describe('focus', () => {
  it('goes back to where it was when the list of shortcuts closes, however it was opened', async () => {
    const user = userEvent.setup();
    render(workspace(richRun(), 'done'));
    act(() => link('f4').focus());
    await user.keyboard('?');
    await screen.findByRole('dialog', { name: 'Keyboard shortcuts' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(link('f4')).toHaveFocus());

    const button = screen.getByRole('button', { name: 'Keyboard shortcuts' });
    await user.click(button);
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(button).toHaveFocus());
  });

  const inCode = (id: string, line: number) => makeFinding({ id, line });
  const twoFindings = stampRun([
    step('s', 'Step 1', 'review'),
    ...report('s', '1', inCode('f1', 1)),
    ...report('s', '2', inCode('f2', 3)),
    done({ findingCount: 2 }),
  ]);

  it('goes along from a closed finding in the source to its note, for the keyboard only', async () => {
    const user = userEvent.setup();
    render(workspace(twoFindings, 'done', { source: FILES }));
    const stub = (id: string) => pane().querySelector<HTMLElement>(`a[data-select="${id}"]`)!;
    act(() => stub('f2').focus());
    await user.keyboard('{Enter}');
    expect(pane().querySelector('#f2 [data-finding-heading]')).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(link('f2')).toHaveFocus();

    await user.click(stub('f1'));
    expect(pane().querySelector('#f1 [data-finding-heading]')).toBeInTheDocument();
    expect(pane().querySelector('#f1 [data-finding-heading]')).not.toHaveFocus();
  });

  describe('a finding pressed in the source', () => {
    /** Its first line stands at `before`, and `after` once the note above it has closed; its note is 640px high. */
    function lineMoves(before: number, after: number) {
      let pressed = false;
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        const top = pressed ? after : before;
        pressed ||= this.dataset.findingStart === 'f2';
        return { top: this.id === 'f2' ? top + 20 : top, bottom: top + 660, height: 640 } as DOMRect;
      });
      const scrollBy = vi.fn();
      vi.stubGlobal('scrollBy', scrollBy);
      return scrollBy;
    }
    const press = async () => {
      const user = userEvent.setup();
      render(workspace(twoFindings, 'done', { source: FILES }));
      return () => user.click(pane().querySelector<HTMLElement>('a[data-select="f2"]')!);
    };

    it('stays where it was pressed, although the open note above it closes', async () => {
      const click = await press();
      const scrollBy = lineMoves(300, -340);
      await click();
      expect(scrollBy).toHaveBeenCalledExactlyOnceWith(0, -640);
    });

    it('moves up as far as its note needs, when it was pressed at the lower edge of the window', async () => {
      const click = await press();
      const scrollBy = lineMoves(window.innerHeight - 30, window.innerHeight - 30);
      await click();
      expect(scrollBy).toHaveBeenCalledExactlyOnceWith(0, 190);
    });
  });

  it('opens a file that was closed by hand when its finding is chosen again', async () => {
    const user = userEvent.setup();
    render(workspace(twoFindings, 'done', { source: FILES }));
    const file = () => within(pane()).getByRole('button', { name: /src\/app\.js/ });
    await user.click(file());
    expect(file()).toHaveAttribute('aria-expanded', 'false');
    await user.click(link('f1')); // it was selected all along
    expect(file()).toHaveAttribute('aria-expanded', 'true');
    expect(pane().querySelector('#f1 [data-finding-heading]')).toBeInTheDocument();
  });
});

describe('findings that say the same', () => {
  const same = (id: string, line: number, issue = 'This value is never checked.'): RunEventInput[] =>
    report('s', id, makeFinding({ id, line, issue }));
  const events = stampRun([
    step('s', 'Step 1', 'review'),
    ...same('f1', 1),
    ...same('f2', 3),
    ...same('f3', 4, 'Something else.'),
    done({ findingCount: 3 }),
  ]);

  it('are told apart by the line they are about', () => {
    render(workspace(events, 'done', { source: FILES }));
    expect(link('f1')).toHaveTextContent('const a = 1;');
    expect(link('f2')).toHaveTextContent('const c = 3;');
    expect(link('f3')).not.toHaveTextContent('const d = 4;');
  });

  it('stay as they are where there is no code to quote', () => {
    render(workspace(events, 'done'));
    expect(link('f1')).toHaveTextContent('This value is never checked.');
    expect(link('f1').querySelector('code')).toHaveTextContent('app.js:1');
  });
});

describe('filters', () => {
  it('go back to the finding in the address after they have hidden all of them', async () => {
    const user = userEvent.setup();
    render(workspace(richRun(), 'done'));
    await user.click(link('f4'));
    await user.click(screen.getByRole('button', { name: 'Category' }));
    await user.click(await screen.findByRole('menuitemcheckbox', { name: /^Bug/ }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'File' }));
    await user.click(await screen.findByRole('menuitemcheckbox', { name: /auth\.js/ }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    expect(screen.getByText('No findings match these filters.')).toBeInTheDocument();

    await user.click(screen.getAllByRole('button', { name: 'Clear filters' })[1]);
    expect(window.location.hash).toBe('#f4');
    expect(link('f4')).toHaveAttribute('aria-current', 'true');
    expect(link('f4')).toHaveFocus();
  });
});

describe('the summary', () => {
  const withSummary = (summary: string) => stampRun([...RICH_STAGES.source, done({ findingCount: 0, summary })]);

  it('keeps its paragraphs, and all of a long one is in the page before "More" is pressed', async () => {
    const user = userEvent.setup();
    const long = `Two problems:\n\n1. Injection.\n2. Leak.\n\n${'The rest of the change is fine. '.repeat(8)}`.trim();
    render(workspace(withSummary(long), 'done'));
    const summary = document.getElementById('review-summary-text')!;
    expect(summary.textContent).toBe(long);
    expect(summary).toHaveClass('whitespace-pre-line');
    const more = screen.getByRole('button', { name: 'More of the summary' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    await user.click(more);
    expect(screen.getByRole('button', { name: 'Less of the summary' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('has nothing to open when it is short', () => {
    render(workspace(withSummary('Small and tidy.'), 'done'));
    expect(screen.getByText('Small and tidy.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /of the summary/ })).not.toBeInTheDocument();
  });
});

describe('a simulated review', () => {
  it('claims nothing about code in which no pattern matched: not that it is free of issues, and no score', async () => {
    const user = userEvent.setup();
    const mock = done({ findingCount: 0, overallScore: 9, simulated: true, provider: 'mock', model: 'mock-reviewer' });
    render(workspace(stampRun([...RICH_STAGES.source, mock]), 'done'));
    expect(screen.getByText('The Mock provider reported nothing.')).toBeInTheDocument();
    expect(screen.queryByText('No issues found.')).not.toBeInTheDocument();
    expect(screen.getByText(/It only matches patterns/)).toBeInTheDocument();
    expect(screen.queryByText(/score/)).not.toBeInTheDocument();
    await user.click(screen.getByText('Run details'));
    expect(screen.getByText('Provider')).toBeInTheDocument();
    expect(screen.queryByText('Score')).not.toBeInTheDocument();
  });

  it('says whose score it is when something was found', () => {
    const mock = done({ findingCount: 1, overallScore: 4, simulated: true, provider: 'mock', model: 'mock-reviewer' });
    const events = [step('s', 'Step 1', 'review'), ...report('s', '1', makeFinding({ id: 'f1', line: 1 })), mock];
    render(workspace(stampRun(events), 'done'));
    expect(screen.getByText(/simulated score/)).toHaveTextContent('4/10 simulated score');
  });
});
