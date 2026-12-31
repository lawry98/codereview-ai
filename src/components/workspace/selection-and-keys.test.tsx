// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import ReviewWorkspace, { type ReviewWorkspaceProps } from '@/components/workspace/ReviewWorkspace';
import type { RunEvent } from '@/core/events';
import { buildReviewModel } from '@/lib/review-model';
import '@/test/loaded-review';
import { RICH_FINDINGS, richRun } from '@/test/run-fixtures';

const PR = { kind: 'github_pr', owner: 'acme', repo: 'projects-api', number: 42 } as const;

function workspace(events: RunEvent[] = richRun(), overrides: Partial<ReviewWorkspaceProps> = {}) {
  const status = events.some((event) => event.type === 'done') ? 'done' : 'running';
  return (
    <>
      <label>
        Note <input />
      </label>
      <ReviewWorkspace
        model={buildReviewModel({ events, status, error: null })}
        title="acme/projects-api#42"
        target={PR}
        source={{ kind: 'github', target: PR, reviewed: null }}
        playback="saved"
        shareId={null}
        actions={{ newReview: { label: 'New review' } }}
        {...overrides}
      />
    </>
  );
}

const list = () => screen.getByRole('list', { name: 'Findings' });
const link = (id: string) => list().querySelector<HTMLElement>(`[data-finding-id="${id}"] a`)!;
const selected = () => list().querySelector('[aria-current="true"]')?.getAttribute('href')?.slice(1);
const pane = () => screen.getByRole('region', { name: 'Source' });
const heading = (id: string) => pane().querySelector<HTMLElement>(`#${id} [data-finding-heading]`)!;
const activeTab = () => screen.getByRole('tab', { selected: true }).textContent;

const scrolled = vi.fn();
beforeEach(() => {
  window.history.replaceState(null, '', '/r/demo');
  localStorage.clear();
  scrolled.mockClear();
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled((this.getAttribute('data-finding-start') ?? this.id) || this.tagName);
  };
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('selection and the address', () => {
  it('a click selects, names the finding in the address and scrolls the source; Back returns', async () => {
    const user = userEvent.setup();
    render(workspace());
    expect(selected()).toBe('f1');
    expect(window.location.hash).toBe(''); // a default is not a choice

    await user.click(link('f4'));
    expect(selected()).toBe('f4');
    expect(window.location.hash).toBe('#f4');
    expect(scrolled).toHaveBeenCalledWith('f4');
    await user.click(link('f7'));
    expect(window.location.hash).toBe('#f7');

    act(() => window.history.back());
    await waitFor(() => expect(selected()).toBe('f4'));
    act(() => window.history.back());
    await waitFor(() => expect(selected()).toBe('f1'));
    expect(window.location.pathname).toBe('/r/demo');
  });

  it('takes the focus along when Back leads from one note to the one before, and leaves it alone elsewhere', async () => {
    const user = userEvent.setup();
    render(workspace());
    link('f4').focus();
    await user.keyboard('{Enter}');
    link('f7').focus();
    await user.keyboard('{Enter}');
    expect(heading('f7')).toHaveFocus();
    act(() => window.history.back());
    await waitFor(() => expect(heading('f4')).toHaveFocus());

    link('f1').focus();
    act(() => window.history.back());
    await waitFor(() => expect(selected()).toBe('f1'));
    expect(link('f1')).toHaveFocus();
  });

  it('opens the finding the address names', async () => {
    window.history.replaceState(null, '', '#f5');
    render(workspace());
    expect(selected()).toBe('f5');
    await waitFor(() => expect(scrolled).toHaveBeenCalledWith('f5'));
  });

  it('opens "Left out" for a link to a dropped finding, and goes to the target of a merged one', () => {
    window.history.replaceState(null, '', '#f6');
    const { unmount } = render(workspace());
    expect(screen.getByText('Left out').closest('details')).toHaveAttribute('open');
    expect(document.querySelector('#f6')).toHaveAttribute('data-dropped-finding-id', 'f6');
    unmount();
    window.history.replaceState(null, '', '#f3');
    render(workspace());
    expect(selected()).toBe('f1');
  });

  it('leaves a click with a modifier to the browser', () => {
    render(workspace());
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true });
    // jsdom would follow the link itself: stop it after the row has seen the click.
    document.addEventListener('click', (event) => event.preventDefault(), { once: true });
    act(() => void link('f4').dispatchEvent(click));
    expect(selected()).toBe('f1');
  });

  it('keeps the first finding that landed selected while more arrive, and any later choice', async () => {
    const events = richRun('review');
    const landed = events.flatMap((event, index) => (event.type === 'finding' ? [index] : []));
    const upTo = (count: number) => events.slice(0, landed[count - 1] + 1);
    const view = render(workspace(upTo(1), { playback: 'live' }));
    expect(selected()).toBe('f1');
    view.rerender(workspace(upTo(4), { playback: 'live' }));
    await userEvent.click(link('f4'));
    view.rerender(workspace(upTo(8), { playback: 'live' }));
    expect(selected()).toBe('f4');
    view.rerender(workspace(richRun(), { playback: 'live' }));
    expect(selected()).toBe('f4');
  });

  it('forgets the address when a run starts, so an old link does not pick a new finding', () => {
    window.history.replaceState(null, '', '#f4');
    const { rerender } = render(workspace(richRun('source'), { playback: 'live' }));
    expect(window.location.hash).toBe('');
    rerender(workspace(richRun('review'), { playback: 'live' }));
    expect(selected()).toBe('f1');
  });

  it('scrolls to the first finding of a run once, on a wide screen at the top of the page', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
    const events = richRun('review');
    const first = events.findIndex((event) => event.type === 'finding');
    const { rerender } = render(workspace(events.slice(0, first), { playback: 'live' }));
    expect(scrolled).not.toHaveBeenCalled();
    rerender(workspace(events.slice(0, first + 1), { playback: 'live' }));
    expect(scrolled.mock.calls).toEqual([['f1']]);
    rerender(workspace(richRun(), { playback: 'live' }));
    expect(scrolled).toHaveBeenCalledTimes(1);
  });

  it('switches from Activity to the source for a finding chosen in either', async () => {
    const user = userEvent.setup();
    render(workspace());
    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    await user.click(link('f4'));
    expect(activeTab()).toBe('Findings by file');

    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    await user.click(within(screen.getByRole('tabpanel')).getByRole('link', { name: /Reported f5/ }));
    expect(activeTab()).toBe('Findings by file');
    expect(selected()).toBe('f5');
  });
});

describe('keys', () => {
  it('j and k walk the list from anywhere on the page, without filling the history', async () => {
    const user = userEvent.setup();
    const push = vi.spyOn(window.history, 'pushState');
    render(workspace());
    await user.keyboard('k'); // already at the top
    expect(selected()).toBe('f1');
    await user.keyboard('jj');
    expect(selected()).toBe('f4');
    expect(window.location.hash).toBe('#f4');
    expect(link('f4')).toHaveFocus();
    await user.keyboard('k');
    expect(selected()).toBe('f8');
    await user.keyboard('jjjjjjjj');
    expect(selected()).toBe('f7');
    expect(push).not.toHaveBeenCalled();
  });

  it('arrows do the same in the list, from the row that has focus', async () => {
    const user = userEvent.setup();
    render(workspace());
    await user.keyboard('{ArrowDown}');
    expect(selected()).toBe('f1'); // not in the list
    act(() => link('f4').focus());
    await user.keyboard('{ArrowDown}');
    expect(selected()).toBe('f2');
    expect(link('f2')).toHaveFocus();
    await user.keyboard('{ArrowUp}{ArrowUp}');
    expect(selected()).toBe('f8');
  });

  it('Enter opens a finding and goes to its note, j goes on from there, Esc goes back to the row', async () => {
    const user = userEvent.setup();
    const push = vi.spyOn(window.history, 'pushState');
    render(workspace());
    act(() => link('f4').focus());
    await user.keyboard('{Enter}');
    expect(push).toHaveBeenCalledTimes(1);
    expect(selected()).toBe('f4');
    expect(heading('f4')).toHaveFocus();
    await user.keyboard('j');
    expect(heading('f2')).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(link('f2')).toHaveFocus();
  });

  it('c copies the suggested code, or the suggestion when there is none', async () => {
    const user = userEvent.setup();
    const success = vi.spyOn(toast, 'success').mockReturnValue('id');
    render(workspace());
    await user.keyboard('c');
    await waitFor(() => expect(success).toHaveBeenLastCalledWith('Code copied'));
    expect(await navigator.clipboard.readText()).toBe(RICH_FINDINGS.f1.fixedCode);
    await user.keyboard('jc');
    await waitFor(() => expect(success).toHaveBeenLastCalledWith('Finding copied'));
    expect(await navigator.clipboard.readText()).toBe(RICH_FINDINGS.f8.suggestion);
  });

  it('says so when the browser refuses to copy', async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const error = vi.spyOn(toast, 'error').mockReturnValue('id');
    render(workspace());
    await user.keyboard('c');
    await waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringContaining('blocked copying')));
  });

  it('a switches between the source and Activity, and takes focus to the tab when its content goes', async () => {
    const user = userEvent.setup();
    render(workspace());
    act(() => link('f1').focus());
    await user.keyboard('{Enter}a');
    expect(activeTab()).toBe('Activity');
    expect(screen.getByRole('tab', { name: 'Activity' })).toHaveFocus();
    await user.keyboard('a');
    expect(activeTab()).toBe('Findings by file');
    // Focus outside the pane stays where it is.
    act(() => link('f4').focus());
    await user.keyboard('a');
    expect(link('f4')).toHaveFocus();
  });

  it('? lists the shortcuts, and the switch there turns the single keys off for good', async () => {
    const user = userEvent.setup();
    const { unmount } = render(workspace());
    await user.keyboard('?');
    const dialog = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' });
    expect(within(dialog).getAllByRole('term').map((term) => term.textContent)).toEqual([
      'jk', 'c', 'a', '?', '↓↑', 'Enter', 'Esc',
    ]);
    await user.keyboard('j'); // not behind an open dialog
    expect(document.querySelector('ul[aria-label="Findings"] [aria-current="true"]')).toHaveAttribute('href', '#f1');

    await user.click(within(dialog).getByRole('switch', { name: 'Single-key shortcuts' }));
    expect(localStorage.getItem('codereview:shortcuts')).toBe('false');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.keyboard('jac?');
    expect(selected()).toBe('f1');
    expect(activeTab()).toBe('Findings by file');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    act(() => link('f1').focus());
    await user.keyboard('{ArrowDown}'); // not a character key
    expect(selected()).toBe('f8');

    // A later visit remembers it, and the button still opens the dialog to turn them on again.
    unmount();
    window.history.replaceState(null, '', '/r/demo');
    render(workspace());
    await user.keyboard('j');
    expect(selected()).toBe('f1');
    await user.click(screen.getByRole('button', { name: 'Keyboard shortcuts' }));
    await user.click(await screen.findByRole('switch', { name: 'Single-key shortcuts' }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.keyboard('j');
    expect(selected()).toBe('f8');
  });

  it('leaves out what a review without events cannot do', async () => {
    const user = userEvent.setup();
    const { container } = render(
      workspace(richRun(), {
        model: { ...buildReviewModel({ events: richRun(), status: 'done', error: null }), timeline: null },
      }),
    );
    await user.keyboard('a?');
    const dialog = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' });
    expect(within(dialog).queryByText(/Activity/)).not.toBeInTheDocument();
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(1);
  });

  it('does nothing while typing, in an open menu, or with Ctrl, Alt or Meta', async () => {
    const user = userEvent.setup();
    render(workspace());
    await user.type(screen.getByRole('textbox', { name: 'Note' }), 'jack?');
    expect(screen.getByRole('textbox', { name: 'Note' })).toHaveValue('jack?');
    expect(selected()).toBe('f1');
    act(() => (document.activeElement as HTMLElement).blur());
    for (const modifier of ['ctrlKey', 'altKey', 'metaKey']) fireEvent.keyDown(document.body, { key: 'j', [modifier]: true });
    expect(selected()).toBe('f1');
    await user.click(screen.getByRole('button', { name: 'Category' }));
    await screen.findByRole('menu');
    await user.keyboard('j');
    expect(document.querySelector('ul[aria-label="Findings"] [aria-current="true"]')).toHaveAttribute('href', '#f1');
  });
});
