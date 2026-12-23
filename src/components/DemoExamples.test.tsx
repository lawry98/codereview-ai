// @vitest-environment jsdom
import { render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import DemoExamples, {
  DEMO_EXAMPLES_MESSAGES,
  MULTI_AGENT_RECORDING_TITLE,
  useDemoExamples,
  type DemoExamplesProps,
} from '@/components/DemoExamples';
import type { DemoExampleSummary } from '@/core/demo/schema';
import { DEMO_EXAMPLES_ENDPOINT } from '@/lib/run-protocol';

const SQL: DemoExampleSummary = {
  slug: 'ts-sql-injection',
  title: 'Product search endpoint',
  summary: 'A search route that builds its query from the request.',
  languages: ['typescript'],
  categories: ['security', 'performance'],
  bugCount: 2,
  bugs: [
    {
      id: 'b1',
      file: 'src/routes/products.ts',
      startLine: 54,
      endLine: 56,
      category: 'security',
      severity: 'critical',
      title: 'SQL built by string concatenation',
      explanation: 'The search term is interpolated into the SQL text, so a crafted query can run arbitrary SQL.',
    },
    {
      id: 'b2',
      file: 'src/routes/products.ts',
      startLine: 53,
      endLine: 53,
      category: 'performance',
      severity: 'warning',
      title: 'Unbounded result set',
      explanation: 'No LIMIT: a broad search returns every row.',
    },
  ],
  recordingId: 'demo-ts-sql-injection',
  recordingSimulated: true,
  recordingMode: 'multi-agent',
};

const GO: DemoExampleSummary = {
  slug: 'go-path-traversal',
  title: 'Export download endpoint',
  summary: 'Serves exported files by name.',
  languages: ['go'],
  categories: ['security'],
  bugCount: 1,
  bugs: [
    {
      id: 'b1',
      file: 'exports.go',
      startLine: 51,
      endLine: 57,
      category: 'security',
      severity: 'critical',
      title: 'Path traversal in the file name',
      explanation: 'The name is joined to the export directory without cleaning it.',
    },
  ],
  recordingId: null,
  recordingSimulated: null,
  recordingMode: null,
};

const RECORDED_LIVE: DemoExampleSummary = {
  ...GO,
  slug: 'js-jwt-decode',
  title: 'Bearer-token auth middleware',
  recordingId: 'demo-js-jwt-decode',
  recordingSimulated: false,
  recordingMode: 'single-agent',
};

function renderGallery(overrides: Partial<DemoExamplesProps> = {}) {
  const props: DemoExamplesProps = {
    examples: [SQL, GO],
    onReplay: vi.fn(),
    onRunLive: vi.fn(),
    liveActionHint: 'Uses 1 free run',
    ...overrides,
  };
  render(<DemoExamples {...props} />);
  return props;
}

/** The card (list item) of the example with this title. */
function card(title: string): HTMLElement {
  const item = screen.getByRole('heading', { name: title }).closest('li');
  if (!item) throw new Error(`No card for ${title}`);
  return item;
}

describe('DemoExamples', () => {
  it('renders one card per example with its title, summary, badges and planted-bug count', () => {
    renderGallery();

    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    const sql = within(card(SQL.title));
    expect(sql.getByText(SQL.summary)).toBeInTheDocument();
    expect(sql.getByText('TypeScript')).toBeInTheDocument();
    expect(sql.getByText('Security')).toBeInTheDocument();
    expect(sql.getByText('Performance')).toBeInTheDocument();
    expect(sql.getByText('2 planted bugs')).toBeInTheDocument();

    const go = within(card(GO.title));
    expect(go.getByText('Go')).toBeInTheDocument();
    expect(go.getByText('1 planted bug')).toBeInTheDocument();
  });

  it('passes the example to onReplay and onRunLive and shows the live-action hint', async () => {
    const user = userEvent.setup();
    const props = renderGallery({ liveActionHint: 'Uses your API key' });
    const sql = within(card(SQL.title));

    await user.click(sql.getByRole('button', { name: 'Watch recorded run' }));
    expect(props.onReplay).toHaveBeenCalledTimes(1);
    expect(props.onReplay).toHaveBeenCalledWith(SQL);

    const runLive = within(card(GO.title)).getByRole('button', { name: 'Run live' });
    expect(runLive).toHaveAccessibleDescription('Uses your API key');
    await user.click(runLive);
    expect(props.onRunLive).toHaveBeenCalledTimes(1);
    expect(props.onRunLive).toHaveBeenCalledWith(GO);
  });

  it('works from the keyboard', async () => {
    const user = userEvent.setup();
    const props = renderGallery({ examples: [SQL] });

    await user.tab();
    expect(screen.getByRole('button', { name: 'Watch recorded run' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(props.onReplay).toHaveBeenCalledWith(SQL);

    await user.tab();
    expect(screen.getByRole('button', { name: 'Run live' })).toHaveFocus();
    await user.keyboard(' ');
    expect(props.onRunLive).toHaveBeenCalledWith(SQL);

    await user.tab();
    const reveal = screen.getByRole('button', { name: 'Reveal planted bugs' });
    expect(reveal).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(reveal).toHaveAttribute('aria-expanded', 'true');
  });

  it('labels simulated recordings and never labels a recording from a real provider as simulated', () => {
    renderGallery({ examples: [SQL, RECORDED_LIVE] });

    const simulated = within(card(SQL.title)).getByText('Simulated recording');
    expect(simulated).toBeInTheDocument();
    // SQL is a multi-agent recording: its mode badge follows the Simulated label, which stays.
    expect(within(card(SQL.title)).getByRole('button', { name: 'Watch recorded run' })).toHaveAccessibleDescription(
      'Simulated recording Multi-agent',
    );
    expect(within(card(RECORDED_LIVE.title)).queryByText('Simulated recording')).not.toBeInTheDocument();
    expect(within(card(RECORDED_LIVE.title)).getByRole('button', { name: 'Watch recorded run' })).toBeEnabled();
  });

  it('shows a "Multi-agent" badge only for recordings made in multi-agent mode', () => {
    const MULTI_LIVE: DemoExampleSummary = {
      ...RECORDED_LIVE,
      slug: 'py-pagination-off-by-one',
      title: 'Paginated listing endpoint',
      recordingId: 'demo-py-pagination-off-by-one',
      recordingMode: 'multi-agent',
    };
    renderGallery({ examples: [SQL, GO, RECORDED_LIVE, MULTI_LIVE] });

    const sqlBadge = within(card(SQL.title)).getByText('Multi-agent');
    expect(sqlBadge).toHaveAttribute('title', MULTI_AGENT_RECORDING_TITLE);
    expect(within(card(SQL.title)).getByText('Simulated recording')).toBeInTheDocument();

    // A multi-agent recording from a real provider gets the badge but is never called simulated.
    const multiLive = within(card(MULTI_LIVE.title));
    expect(multiLive.getByText('Multi-agent')).toBeInTheDocument();
    expect(multiLive.queryByText('Simulated recording')).not.toBeInTheDocument();
    expect(multiLive.getByRole('button', { name: 'Watch recorded run' })).toHaveAccessibleDescription(
      'No key or credits needed Multi-agent',
    );

    // Single-agent recordings and examples without a recording get no mode badge.
    const single = within(card(RECORDED_LIVE.title));
    expect(single.queryByText('Multi-agent')).not.toBeInTheDocument();
    expect(single.getByRole('button', { name: 'Watch recorded run' })).toHaveAccessibleDescription(
      'No key or credits needed',
    );
    const unrecorded = within(card(GO.title));
    expect(unrecorded.queryByText('Multi-agent')).not.toBeInTheDocument();
    expect(unrecorded.getByRole('button', { name: 'Watch recorded run' })).toHaveAccessibleDescription(
      DEMO_EXAMPLES_MESSAGES.noRecording,
    );
  });

  it('disables "Watch recorded run" with an explanation when the example has no recording', async () => {
    const user = userEvent.setup();
    const props = renderGallery();
    const go = within(card(GO.title));

    const replay = go.getByRole('button', { name: 'Watch recorded run' });
    expect(replay).toBeDisabled();
    expect(replay).toHaveAccessibleDescription(DEMO_EXAMPLES_MESSAGES.noRecording);
    expect(go.queryByText('Simulated recording')).not.toBeInTheDocument();
    await user.click(replay);
    expect(props.onReplay).not.toHaveBeenCalled();
    expect(go.getByRole('button', { name: 'Run live' })).toBeEnabled();
  });

  it('disables every action while disabled', async () => {
    const user = userEvent.setup();
    const props = renderGallery({ disabled: true });

    for (const button of screen.getAllByRole('button', { name: /Watch recorded run|Run live/ })) {
      expect(button).toBeDisabled();
      await user.click(button);
    }
    expect(props.onReplay).not.toHaveBeenCalled();
    expect(props.onRunLive).not.toHaveBeenCalled();
    // The answer key stays available.
    expect(screen.getAllByRole('button', { name: 'Reveal planted bugs' })[0]).toBeEnabled();
  });

  it('puts the two actions in a wrapping row instead of fixed columns, so the buttons never overlap', () => {
    // jsdom has no layout, so this pins the classes the layout relies on (measured in Chromium from 320 to 1440 px):
    // a wrapping flex row whose items keep their content-based minimum width (no min-w-0, no overflow clipping).
    renderGallery();

    for (const title of [SQL.title, GO.title]) {
      const actions = within(card(title));
      const watch = actions.getByRole('button', { name: 'Watch recorded run' });
      const live = actions.getByRole('button', { name: 'Run live' });
      const watchColumn = watch.parentElement;
      const liveColumn = live.parentElement;
      const row = watchColumn?.parentElement;

      expect(row).not.toBeNull();
      expect(liveColumn?.parentElement).toBe(row);
      expect(row).toHaveClass('flex', 'flex-wrap');
      expect(row?.className).not.toMatch(/(^|\s)(\S+:)?grid(-cols-\S+)?(\s|$)/);
      for (const column of [watchColumn, liveColumn]) {
        expect(column).toHaveClass('flex', 'flex-col', 'grow');
        expect(column?.className).toMatch(/(^|\s)basis-\S+/);
        expect(column?.className).not.toMatch(/(^|\s)(min-w-0|overflow-\S+)(\s|$)/);
      }
      for (const button of [watch, live]) {
        expect(button).toHaveClass('whitespace-nowrap');
        expect(button.className).not.toMatch(/(^|\s)(min-w-0|overflow-\S+|truncate)(\s|$)/);
      }
    }
  });

  it('reveals and hides the planted bugs of one card', async () => {
    const user = userEvent.setup();
    renderGallery();
    const sql = within(card(SQL.title));
    const toggle = sql.getByRole('button', { name: 'Reveal planted bugs' });

    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(sql.queryByText(SQL.bugs[0].title)).not.toBeInTheDocument();
    const panel = document.getElementById(toggle.getAttribute('aria-controls') ?? '');
    expect(panel).not.toBeNull();
    expect(panel).not.toBeVisible();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(toggle).toHaveAccessibleName('Hide planted bugs');
    expect(panel).toBeVisible();
    const bugs = within(panel as HTMLElement).getAllByRole('listitem');
    expect(bugs).toHaveLength(2);
    const first = within(bugs[0]);
    expect(first.getByText('SQL built by string concatenation')).toBeInTheDocument();
    expect(first.getByText('src/routes/products.ts:54-56')).toBeInTheDocument();
    expect(first.getByText('Security')).toBeInTheDocument();
    expect(first.getByText('critical')).toBeInTheDocument();
    expect(first.getByText(SQL.bugs[0].explanation)).toBeInTheDocument();
    const second = within(bugs[1]);
    expect(second.getByText('src/routes/products.ts:53-53')).toBeInTheDocument();
    expect(second.getByText('Performance')).toBeInTheDocument();
    expect(second.getByText('warning')).toBeInTheDocument();
    // Other cards stay collapsed.
    expect(within(card(GO.title)).queryByText(GO.bugs[0].title)).not.toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(sql.queryByText(SQL.bugs[0].title)).not.toBeInTheDocument();
  });

  it('shows a loading state without cards', () => {
    renderGallery({ examples: [], loading: true });

    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-busy', 'true');
    expect(status).toHaveTextContent('Loading demo examples');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows an error instead of the cards', () => {
    renderGallery({ error: 'The demo examples could not be loaded.' });

    expect(screen.getByRole('alert')).toHaveTextContent('The demo examples could not be loaded.');
    expect(screen.queryByRole('listitem')).not.toBeInTheDocument();
  });

  it('says so when there are no examples', () => {
    renderGallery({ examples: [] });

    expect(screen.getByText(DEMO_EXAMPLES_MESSAGES.empty)).toBeInTheDocument();
  });
});

describe('useDemoExamples', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('loads and validates the examples', async () => {
    const fetchMock = vi.fn(async () => Response.json({ examples: [SQL, GO] }));
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderHook(() => useDemoExamples());
    expect(result.current).toEqual({ examples: [], loading: true, error: null });

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current).toEqual({ examples: [SQL, GO], loading: false, error: null });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]).toEqual([
      DEMO_EXAMPLES_ENDPOINT,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    ]);
  });

  it('reports a server error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'Server misconfigured' }, { status: 500 })));

    const { result } = renderHook(() => useDemoExamples());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current).toEqual({ examples: [], loading: false, error: DEMO_EXAMPLES_MESSAGES.unavailable });
  });

  it('reports a network failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );

    const { result } = renderHook(() => useDemoExamples());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe(DEMO_EXAMPLES_MESSAGES.network);
    expect(result.current.examples).toEqual([]);
  });

  it('rejects a body that does not match the summary schema', async () => {
    // Summaries never carry file contents, diffs or evidence: an unexpected key fails validation.
    const leaky = { ...SQL, files: { 'src/routes/products.ts': 'export {}' } };
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ examples: [leaky] })));

    const { result } = renderHook(() => useDemoExamples());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current).toEqual({ examples: [], loading: false, error: DEMO_EXAMPLES_MESSAGES.invalid });
  });

  it('rejects a body that is not JSON', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>oops</html>', { status: 200 })));

    const { result } = renderHook(() => useDemoExamples());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe(DEMO_EXAMPLES_MESSAGES.invalid);
  });

  it('aborts the request on unmount without updating state', async () => {
    let signal: AbortSignal | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
        signal = init?.signal ?? undefined;
        return new Promise<Response>(() => {});
      }),
    );

    const { result, unmount } = renderHook(() => useDemoExamples());
    expect(signal?.aborted).toBe(false);
    unmount();
    expect(signal?.aborted).toBe(true);
    expect(result.current.loading).toBe(true);
  });
});
