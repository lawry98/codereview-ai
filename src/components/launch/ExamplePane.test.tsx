// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import ExamplePane, { ExampleDetails, type ExampleViewProps } from '@/components/launch/ExamplePane';
import { makeExample } from '@/components/launch/example-fixture';
import { DEMO_EXAMPLES_MESSAGES } from '@/components/launch/use-demo-examples';
import type { UseDemoSource } from '@/components/source/use-demo-source';

const SQL = makeExample();
const SOURCE: UseDemoSource = {
  status: 'ready',
  retry: vi.fn(),
  body: {
    slug: SQL.slug,
    pr: { title: 'Add product search endpoint', description: '' },
    files: [
      {
        path: 'src/routes/products.ts',
        previousPath: null,
        status: 'added',
        additions: 60,
        deletions: 0,
        patch: null,
        head: Array.from({ length: 60 }, (_, index) => `const line${index + 1} = ${index + 1};`).join('\n'),
      },
    ],
  },
};

function viewProps(
  overrides: Partial<Omit<ExampleViewProps, 'actions'>> & { actions?: Partial<ExampleViewProps['actions']> } = {},
): ExampleViewProps {
  return {
    example: SQL,
    source: SOURCE,
    ...overrides,
    actions: {
      cost: { credits: { remaining: 3, limit: 3 }, exhausted: false, byokActive: false, multiAgent: false },
      onReplay: vi.fn(),
      onRunLive: vi.fn(),
      onStop: vi.fn(),
      starting: null,
      blocked: false,
      blockedReason: null,
      refusal: null,
      ...overrides.actions,
    },
  };
}

const watch = () => screen.getByRole('button', { name: 'Watch the recorded review' });
const live = () => screen.getByRole('button', { name: 'Run live' });

beforeEach(() => {
  // jsdom does not implement scrolling.
  Element.prototype.scrollIntoView = vi.fn();
});

describe('ExamplePane', () => {
  it('names the pull request, says what it does and shows its diff', () => {
    render(<ExamplePane {...viewProps()} />);

    const pane = screen.getByRole('region', { name: 'Add product search endpoint' });
    expect(within(pane).getByText(SQL.summary)).toBeInTheDocument();
    expect(within(pane).getByRole('heading', { name: /src\/routes\/products\.ts/ })).toBeInTheDocument();
  });

  it('works from the keyboard', async () => {
    const user = userEvent.setup();
    const props = viewProps();
    render(<ExamplePane {...props} />);

    await user.tab();
    expect(watch()).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(props.actions.onReplay).toHaveBeenCalledTimes(1);

    await user.tab();
    expect(live()).toHaveFocus();
    await user.keyboard(' ');
    expect(props.actions.onRunLive).toHaveBeenCalledTimes(1);

    await user.tab();
    const reveal = screen.getByRole('button', { name: 'Reveal planted bugs' });
    expect(reveal).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(reveal).toHaveAttribute('aria-expanded', 'true');
  });

  it.each([
    [{ recordingSimulated: true, recordingMode: 'multi-agent' }, 'Simulated multi-agent recording, free.'],
    [{ recordingSimulated: true, recordingMode: 'single-agent' }, 'Simulated recording, free.'],
    // Never called simulated when a real provider made it.
    [{ recordingSimulated: false, recordingMode: 'multi-agent' }, 'Multi-agent recording, free.'],
    [{ recordingSimulated: false, recordingMode: 'single-agent' }, 'Recording, free.'],
  ] as const)('says what kind of recording it is: %o', (recording, text) => {
    render(<ExamplePane {...viewProps({ example: { ...SQL, ...recording } })} />);
    expect(watch()).toBeEnabled();
    expect(watch()).toHaveAccessibleDescription(text);
  });

  it('switches "Watch" off, with the reason, when there is no recording', async () => {
    const user = userEvent.setup();
    const props = viewProps({
      example: { ...SQL, recordingId: null, recordingSimulated: null, recordingMode: null },
    });
    render(<ExamplePane {...props} />);

    expect(watch()).toBeDisabled();
    expect(watch()).toHaveAccessibleDescription(DEMO_EXAMPLES_MESSAGES.noRecording);
    await user.click(watch());
    expect(props.actions.onReplay).not.toHaveBeenCalled();
    expect(live()).toBeEnabled();
  });

  it.each([
    [{}, 'A live run uses 1 of your 3 free runs.'],
    [{ multiAgent: true }, 'A live multi-agent run uses 1 of your 3 free runs.'],
    [{ credits: { remaining: 1, limit: 3 } }, 'A live run uses your last free run today.'],
    [{ credits: null }, 'A live run uses 1 free run.'],
    [{ exhausted: true }, 'No free live runs left today. Use your own API key to run it live.'],
    [{ exhausted: true, byokActive: true }, 'A live run uses your API key.'],
  ])('says what a live run costs: %o', (cost, text) => {
    const base = viewProps();
    render(<ExamplePane {...base} actions={{ ...base.actions, cost: { ...base.actions.cost, ...cost } }} />);
    expect(live()).toHaveAccessibleDescription(text);
    // The server has the last word on free runs: they may have been reset since the count was read.
    expect(live()).toBeEnabled();
  });

  it('switches both actions off while another review runs, and says why; the answer key stays available', async () => {
    const user = userEvent.setup();
    const reason = 'A review is running. Stop it to start another.';
    const props = viewProps({ actions: { blocked: true, blockedReason: reason } });
    render(<ExamplePane {...props} />);

    for (const button of [watch(), live()]) {
      expect(button).toBeDisabled();
      expect(button).toHaveAccessibleDescription(reason);
      await user.click(button);
    }
    expect(props.actions.onReplay).not.toHaveBeenCalled();
    expect(props.actions.onRunLive).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Reveal planted bugs' })).toBeEnabled();
  });

  it('says "Starting" on the pressed action, with Stop beside it', async () => {
    const user = userEvent.setup();
    const props = viewProps({ actions: { starting: 'live' } });
    render(<ExamplePane {...props} />);

    expect(screen.getByRole('button', { name: 'Starting' })).toHaveAttribute('aria-busy', 'true');
    expect(watch()).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Starting' }));
    expect(props.actions.onRunLive).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Stop' }));
    expect(props.actions.onStop).toHaveBeenCalledTimes(1);
  });

  it('reveals and hides the planted bugs, which are nowhere on the page before that', async () => {
    const user = userEvent.setup();
    const { container } = render(<ExamplePane {...viewProps()} />);
    expect(screen.getByText(/2 bugs are planted in this change\. Can you find them\?/)).toBeInTheDocument();
    for (const hint of ['Security', 'Critical', ...SQL.bugs.flatMap((bug) => [bug.title, bug.explanation])]) {
      expect(container.innerHTML).not.toContain(hint);
    }

    const toggle = screen.getByRole('button', { name: 'Reveal planted bugs' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);

    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(toggle).toHaveAccessibleName('Hide planted bugs');
    const bugs = within(screen.getByRole('list', { name: 'Planted bugs' })).getAllByRole('listitem');
    expect(bugs).toHaveLength(2);
    const first = within(bugs[0]);
    expect(first.getByText('SQL built by string concatenation')).toBeInTheDocument();
    expect(first.getByText('src/routes/products.ts')).toBeInTheDocument();
    expect(first.getByText('Security')).toBeInTheDocument();
    expect(first.getByText('Critical')).toBeInTheDocument();
    expect(first.getByText(SQL.bugs[0].explanation)).toBeInTheDocument();
    expect(within(bugs[1]).getByText('Warning')).toBeInTheDocument();

    // The lines lead to the bracket in the code.
    await user.click(first.getByRole('button', { name: 'lines 54–56' }));
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(SQL.bugs[0].title)).not.toBeInTheDocument();
  });

  it('says so when no bugs are planted', () => {
    render(<ExamplePane {...viewProps({ example: { ...SQL, bugCount: 0, bugs: [] } })} />);
    expect(screen.getByText('This example has no planted bugs.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reveal planted bugs' })).not.toBeInTheDocument();
  });

  it('keeps the example usable when its diff cannot be loaded, and loads it again', async () => {
    const user = userEvent.setup();
    const retry = vi.fn();
    render(<ExamplePane {...viewProps({ source: { body: null, status: 'error', retry } })} />);

    expect(screen.getByRole('region', { name: SQL.title })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('The diff could not be loaded.');
    expect(live()).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('never shows the files of the example before it', () => {
    render(<ExamplePane {...viewProps({ example: { ...SQL, slug: 'other', title: 'Another change' } })} />);
    expect(screen.getByRole('region', { name: 'Another change' })).toBeInTheDocument();
    expect(screen.queryByText('src/routes/products.ts')).not.toBeInTheDocument();
  });
});

describe('ExampleDetails (phones)', () => {
  it('has the summary, both actions and the answer key, and opens the diff on request', async () => {
    const user = userEvent.setup();
    render(<ExampleDetails {...viewProps()} />);

    expect(screen.getByText(SQL.summary)).toBeInTheDocument();
    expect(watch()).toBeEnabled();
    expect(live()).toBeEnabled();
    expect(screen.queryByRole('heading', { name: /products\.ts/ })).not.toBeInTheDocument();

    // Without the code on the page, the lines are plain text.
    await user.click(screen.getByRole('button', { name: 'Reveal planted bugs' }));
    expect(screen.getByText(/lines 54–56/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /lines/ })).not.toBeInTheDocument();

    const read = screen.getByRole('button', { name: 'Read the diff' });
    expect(read).toHaveAttribute('aria-expanded', 'false');
    await user.click(read);
    expect(screen.getByRole('button', { name: 'Hide the diff' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('heading', { name: /src\/routes\/products\.ts/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'lines 54–56' })).toBeInTheDocument();
  });
});
