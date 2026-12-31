// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import ExampleList, { type ExampleListProps } from '@/components/launch/ExampleList';
import { makeExample } from '@/test/example-fixture';
import { DEMO_EXAMPLES_MESSAGES } from '@/components/launch/load-demo-examples';

const SQL = makeExample();
const GO = makeExample({
  slug: 'go-path-traversal',
  title: 'Export download endpoint (Go, net/http)',
  languages: ['go'],
  bugCount: 1,
  bugs: [{ ...SQL.bugs[0], file: 'exports.go' }],
});

function renderList(overrides: Partial<ExampleListProps> = {}) {
  const props: ExampleListProps = {
    examples: [SQL, GO],
    loading: false,
    error: null,
    retry: vi.fn(),
    selectedSlug: SQL.slug,
    onSelect: vi.fn(),
    ...overrides,
  };
  render(<ExampleList {...props} />);
  return props;
}

describe('ExampleList', () => {
  it('has one row per example with its name, language and number of planted bugs', () => {
    renderList();

    const rows = within(screen.getByRole('list', { name: 'Demo examples' })).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByRole('button')).toHaveAccessibleName('Product search endpoint TypeScript 2 bugs');
    expect(within(rows[1]).getByRole('button')).toHaveAccessibleName('Export download endpoint Go 1 bug');
  });

  it('gives no hint of what the bugs are', () => {
    const { container } = render(
      <ExampleList examples={[SQL]} loading={false} error={null} retry={vi.fn()} selectedSlug={SQL.slug} onSelect={vi.fn()} />,
    );
    for (const hint of ['Security', 'Performance', 'Critical', SQL.bugs[0].title, SQL.bugs[0].file]) {
      expect(container.innerHTML).not.toContain(hint);
    }
  });

  it('selects from the keyboard and marks the selected row', async () => {
    const user = userEvent.setup();
    const { onSelect } = renderList();
    const [sql, go] = screen.getAllByRole('button');
    expect(sql).toHaveAttribute('aria-pressed', 'true');
    expect(go).toHaveAttribute('aria-pressed', 'false');

    go.focus();
    await user.keyboard('{Enter}');
    expect(onSelect).toHaveBeenCalledWith(GO.slug);
  });

  it('opens the example in its row where there is no pane for it', () => {
    renderList({ renderDetails: (example) => <p>Details of {example.slug}</p> });

    const [sql, go] = screen.getAllByRole('button');
    expect(sql).toHaveAttribute('aria-expanded', 'true');
    expect(sql).not.toHaveAttribute('aria-pressed');
    expect(document.getElementById(sql.getAttribute('aria-controls') ?? '')).toHaveTextContent(`Details of ${SQL.slug}`);
    expect(go).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(`Details of ${GO.slug}`)).not.toBeInTheDocument();
  });

  it('shows a loading state without rows', () => {
    renderList({ examples: [], loading: true });

    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-busy', 'true');
    expect(status).toHaveTextContent('Loading examples');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows an error instead of the rows, and loads again', async () => {
    const user = userEvent.setup();
    const { retry } = renderList({ examples: [], error: DEMO_EXAMPLES_MESSAGES.network });

    expect(screen.getByRole('alert')).toHaveTextContent(DEMO_EXAMPLES_MESSAGES.network);
    expect(screen.queryByRole('listitem')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('keeps "Try again" and its focus while the list loads again, and hands it to the first row', async () => {
    const user = userEvent.setup();
    const list = (state: Partial<ExampleListProps>) => (
      <ExampleList examples={[]} loading={false} error={null} retry={vi.fn()} selectedSlug={null} onSelect={vi.fn()} {...state} />
    );
    const failed = { error: DEMO_EXAMPLES_MESSAGES.network };
    const { rerender } = render(list(failed));
    const button = screen.getByRole('button', { name: 'Try again' });
    await user.click(button);
    rerender(list({ ...failed, loading: true }));
    expect(button).toHaveFocus();
    expect(button).toHaveAccessibleName('Loading');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    rerender(list(failed)); // again
    expect(screen.getByRole('alert')).toHaveTextContent(DEMO_EXAMPLES_MESSAGES.network);
    expect(button).toHaveFocus();
    await user.click(button);
    rerender(list({ ...failed, loading: true }));
    rerender(list({ examples: [SQL, GO] }));
    expect(screen.getByRole('button', { name: /^Product search endpoint/ })).toHaveFocus();
  });

  it('says so when there are no examples', () => {
    renderList({ examples: [] });
    expect(screen.getByText(DEMO_EXAMPLES_MESSAGES.empty)).toBeInTheDocument();
  });
});
