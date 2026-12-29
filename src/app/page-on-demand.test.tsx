// @vitest-environment jsdom
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import Home from '@/app/page';
import { ANALYZE_ENDPOINT, CREDITS_ENDPOINT, DEMO_EXAMPLES_ENDPOINT } from '@/lib/run-protocol';
import type { AnalyzeResponse } from '@/types';

vi.mock('next/navigation', () => import('@/test/navigation'));

/** The screen of a review is on a slow line: it arrives when the test says so. */
const line = vi.hoisted(() => {
  let open = () => {};
  const arrived = new Promise<void>((resolve) => (open = resolve));
  return { arrived, open };
});
vi.mock('@/components/workspace/ReviewWorkspace', async (importOriginal) => {
  await line.arrived;
  return importOriginal();
});

const RESULT: AnalyzeResponse = {
  summary: 'Small and tidy.',
  overallScore: 9,
  findings: [],
  improvedCode: null,
  simulated: false,
  provider: 'anthropic',
  model: 'claude-test',
};

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const bodies: Record<string, unknown> = {
        [DEMO_EXAMPLES_ENDPOINT]: { examples: [] },
        [CREDITS_ENDPOINT]: { limit: 3, remaining: 3, globalLimit: 100, globalRemaining: 90, resetAt: '2099-01-02T00:00:00.000Z' },
        [ANALYZE_ENDPOINT]: RESULT,
      };
      return Response.json(bodies[String(input)] ?? {}, { status: String(input) in bodies ? 200 : 404 });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

it('keeps the start page, with the review starting, until the screen of the review has arrived', async () => {
  const user = userEvent.setup();
  render(<Home />);
  await user.click(screen.getByRole('button', { name: 'Paste code' }));
  await user.type(screen.getByRole('textbox', { name: 'Your code' }), 'eval(x)');
  await user.click(screen.getByRole('button', { name: 'Review' }));
  await act(async () => {});

  // The result is there by now, but nothing to show it with: no empty page, and no second start.
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Start a review');
  expect(screen.getByRole('button', { name: 'Starting' })).toHaveAttribute('aria-busy', 'true');

  line.open();
  await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Your code'));
  expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
  expect(screen.getByText('Small and tidy.')).toBeInTheDocument();
});
