// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

import CodeBlock from '@/components/review/CodeBlock';
import FindingState from '@/components/review/FindingState';
import Kbd from '@/components/review/Kbd';
import SeverityLabel from '@/components/review/SeverityLabel';
import SeverityMark from '@/components/review/SeverityMark';
import SimulatedNote from '@/components/review/SimulatedNote';
import { CopyStatusRegion } from '@/components/ui/copied';
import { buildReviewModel, type FindingView } from '@/lib/review-model';
import { richRun, singleRun } from '@/test/run-fixtures';

afterEach(() => vi.restoreAllMocks());

describe('SeverityMark and SeverityLabel', () => {
  it('gives each severity its own shape, hidden from screen readers, and its word', () => {
    const { container } = render(
      <>
        {(['critical', 'warning', 'info'] as const).map((severity) => (
          <span key={severity}>
            <SeverityMark severity={severity} />
            <SeverityLabel severity={severity} />
          </span>
        ))}
      </>,
    );
    const marks = [...container.querySelectorAll('svg')];
    expect(marks.every((mark) => mark.getAttribute('aria-hidden') === 'true')).toBe(true);
    expect(new Set(marks.map((mark) => mark.innerHTML)).size).toBe(3);
    for (const word of ['Critical', 'Warning', 'Info']) expect(screen.getByText(word)).toBeInTheDocument();
  });
});

describe('FindingState', () => {
  const review = buildReviewModel({ events: richRun(), status: 'done', error: null });
  const state = (id: string) => {
    const view = [...review.kept, ...review.leftOut].find((candidate) => candidate.finding.id === id)!;
    const { container, unmount } = render(<FindingState view={view} />);
    const element = container.firstElementChild as HTMLElement | null;
    const found = element && { text: element.textContent, verdict: element.dataset.verdict, proof: element.dataset.proofStatus };
    unmount();
    return found;
  };

  it('says one thing: how it left the result, else its proof, else its verdict', () => {
    expect(state('f1')).toEqual({ text: 'Proven', verdict: 'verified', proof: 'proven' });
    expect(state('f4')).toEqual({ text: 'Fix failed', verdict: 'verified', proof: 'fix_failed' });
    expect(state('f2')).toEqual({ text: 'Verified', verdict: 'verified', proof: undefined });
    expect(state('f5')).toEqual({ text: 'Not verified', verdict: 'unverified', proof: undefined });
    expect(state('f3')).toEqual({ text: 'Merged into f1', verdict: 'merged', proof: undefined });
    expect(state('f6')).toEqual({ text: 'Dropped by verifier', verdict: 'dropped', proof: undefined });
  });

  it('puts the drop before the proof of a dropped finding', () => {
    const proven = review.kept.find((view) => view.finding.id === 'f1')!;
    const dropped: FindingView = { ...proven, verification: 'dropped' };
    render(<FindingState view={dropped} />);
    expect(screen.getByText('Dropped by verifier')).toHaveAttribute('data-verdict', 'dropped');
    expect(screen.queryByText('Proven')).not.toBeInTheDocument();
  });

  it('says "Not checked yet" while the run goes on, and nothing without a verification step', () => {
    const running = buildReviewModel({ events: richRun('review'), status: 'running', error: null });
    const { unmount } = render(<FindingState view={running.kept[0]} />);
    expect(screen.getByText('Not checked yet')).not.toHaveAttribute('data-verdict');
    unmount();
    const single = buildReviewModel({ events: singleRun(), status: 'done', error: null });
    expect(render(<FindingState view={single.kept[0]} />).container).toBeEmptyDOMElement();
  });
});

describe('SimulatedNote', () => {
  it('says why the result is not from a real model', () => {
    const { rerender } = render(<SimulatedNote kind="recorded" />);
    expect(screen.getByText('Simulated.')).toBeInTheDocument();
    expect(screen.getByText(/Recorded with the built-in Mock provider, not a real AI model\./)).toBeInTheDocument();
    rerender(<SimulatedNote kind="live" />);
    expect(screen.getByText(/No AI provider is set up on this server/)).toBeInTheDocument();
  });
});

describe('CodeBlock', () => {
  const hostile = '<script>alert(1)</script>\n<img src=x onerror="alert(2)">';

  it('shows untrusted text as text, in a named block the keyboard can scroll', () => {
    const { container } = render(<CodeBlock code={hostile} label="Output" variant="output" />);
    expect(container.querySelector('script, img')).toBeNull();
    const block = screen.getByRole('group', { name: 'Output' });
    expect(block.tagName).toBe('PRE');
    expect(block).toHaveAttribute('tabindex', '0');
    expect(block.textContent).toBe(hostile);
    expect(screen.queryByRole('button')).not.toBeInTheDocument(); // output has nothing to copy
  });

  it('goes on below a long line past its own indentation, and keeps every line end in the text', () => {
    const code = 'if (a) {\n    b();\n\n\tc();\n}';
    const { container, rerender } = render(<CodeBlock code={code} label="Test" />);
    const block = screen.getByRole('group', { name: 'Test' });
    expect(block).toHaveAttribute('data-wrap', 'on');
    expect(block.textContent).toBe(code);
    const hangs = [...container.querySelectorAll<HTMLElement>('code > span')].map((line) => line.style.getPropertyValue('--hang'));
    expect(hangs).toEqual(['', '6ch', '', '8ch', '']);
    rerender(<CodeBlock code={code} label="Test" wrap={false} />);
    expect(block).toHaveAttribute('data-wrap', 'off');
  });

  it('copies exactly the code, whatever is rendered inside, and says so on the button', async () => {
    const user = userEvent.setup();
    const success = vi.spyOn(toast, 'success').mockReturnValue('id');
    render(
      <>
        <CodeBlock code={'let a;\nlet b;'} label="Suggested code, not applied">
          <b>let a;</b>
        </CodeBlock>
        <CopyStatusRegion />
      </>,
    );
    expect(screen.getByText('Suggested code, not applied')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Copy code' }));
    expect(await navigator.clipboard.readText()).toBe('let a;\nlet b;');
    expect(screen.getByRole('button', { name: /Copied/ })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Code copied');
    expect(success).not.toHaveBeenCalled();
  });

  it('says so when the browser refuses to copy', async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const error = vi.spyOn(toast, 'error').mockReturnValue('id');
    render(<CodeBlock code="x" label="Code" hideLabel />);
    expect(screen.queryByText('Code')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Copy code' }));
    expect(error).toHaveBeenCalledWith(expect.stringContaining('blocked copying'));
  });
});

describe('Kbd', () => {
  it('is a kbd element', () => {
    render(<Kbd>j</Kbd>);
    expect(screen.getByText('j').tagName).toBe('KBD');
  });
});
