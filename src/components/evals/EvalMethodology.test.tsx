// @vitest-environment jsdom
/**
 * The /evals methodology. It renders rules and limits from core constants, never a result: no fixture here.
 */
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { MERGE_LINE_TOLERANCE } from '@/core/agent/merge';
import { SPECIALISTS, splitRunLimits } from '@/core/agent/specialists';
import { DEFAULT_AGENT_LIMITS } from '@/core/agent/types';
import { MAX_VERIFIER_EXCERPT_CHARS, VERIFIER_EXCERPT_CONTEXT_LINES } from '@/core/agent/verify-protocol';
import { CATEGORY_CONFIG } from '@/lib/categories';

import EvalMethodology from './EvalMethodology';

function multiAgentSection(): HTMLElement {
  render(<EvalMethodology />);
  return screen.getByTestId('multi-agent-methodology');
}

describe('EvalMethodology: multi-agent mode', () => {
  it('has a "Multi-agent mode" section that says how to run it and that single-agent is the default', () => {
    const section = multiAgentSection();
    expect(screen.getByRole('heading', { level: 3, name: 'Multi-agent mode' })).toBeInTheDocument();
    expect(section).toHaveTextContent('npm run eval -- --live --mode multi-agent');
    expect(section).toHaveTextContent('single-agent (one agent loop reviews the pull request; the default)');
    expect(section).toHaveTextContent('the Results section shows them side by side');
  });

  it('lists the four specialists with the categories each may report, from the roster', () => {
    const section = multiAgentSection();
    expect(SPECIALISTS).toHaveLength(4);
    expect(section).toHaveTextContent('In multi-agent mode 4 specialist reviewers run in parallel');
    for (const specialist of SPECIALISTS) {
      const item = within(section).getByTestId(`specialist-${specialist.id}`);
      const categories = specialist.categories.map((category) => CATEGORY_CONFIG[category].label).join(', ');
      expect(item).toHaveTextContent(`${specialist.label}: ${categories}`);
    }
    expect(within(section).getByTestId('specialist-security')).toHaveTextContent('Security: Security');
    expect(within(section).getByTestId('specialist-maintainability')).toHaveTextContent(
      'Maintainability: Best practice, Refactoring',
    );
    expect(within(section).getAllByRole('listitem')).toHaveLength(SPECIALISTS.length);
  });

  it('states the per-run limits and each specialist share from the core limit split', () => {
    const section = multiAgentSection();
    const split = splitRunLimits(DEFAULT_AGENT_LIMITS, SPECIALISTS.length, { sandbox: false });
    expect(split.specialist.maxTotalTokens).toBe(75_000);
    expect(split.specialistWallMs).toBe(132_000);
    expect(section).toHaveTextContent('limited per run in both modes, not per specialist');
    expect(section).toHaveTextContent(
      'a run may use 400,000 tokens and 240 s of wall time, make 200 file reads and report 30 findings in total',
    );
    expect(section).toHaveTextContent('Each specialist stops at 75,000 tokens or after 132 s');
    expect(section).toHaveTextContent('the verifier uses the tokens the specialists left and the rest of the wall time');
    expect(section).toHaveTextContent('Steps (20) and tool calls (60) are counted per specialist');
  });

  it('describes the merge rule and the verifier rule from their constants', () => {
    const section = multiAgentSection();
    expect(MERGE_LINE_TOLERANCE).toBe(1);
    expect(within(section).getByTestId('merge-line-tolerance')).toHaveTextContent('±1 line');
    expect(section).toHaveTextContent('their categories are compatible');
    expect(VERIFIER_EXCERPT_CONTEXT_LINES).toBe(20);
    expect(MAX_VERIFIER_EXCERPT_CHARS).toBe(8_000);
    expect(section).toHaveTextContent('up to 20 lines of context on each side (at most 8,000 characters)');
    expect(section).toHaveTextContent('one model call per finding, without tools');
    expect(section).toHaveTextContent('keeps a finding only when the code shown supports the issue at the cited lines');
    expect(section).toHaveTextContent('the finding is kept and marked not verified');
  });

  it('says how a multi-agent run is scored, that sandbox proofs are off, and claims no improvement', () => {
    const section = multiAgentSection();
    expect(section).toHaveTextContent('scored on the findings the verifier kept, with the same matching rule and metrics');
    expect(section).toHaveTextContent('before and after compare directly');
    expect(section).toHaveTextContent('it can also remove correct findings, which lowers recall');
    expect(section).toHaveTextContent('only a published run shows which happened');
    expect(section).toHaveTextContent('Sandbox proofs are off in evals: no test is written or run');
    expect(section.textContent).not.toMatch(/improve|better|outperform|more accurate|%/i);
  });

  it('says where the results come from', () => {
    render(<EvalMethodology />);
    const heading = screen.getByRole('heading', { level: 3, name: 'Where the results come from' });
    expect(heading.parentElement).toHaveTextContent('Every result on this page comes from a committed results file');
  });

  it('shows no percentage anywhere', () => {
    const { container } = render(<EvalMethodology />);
    expect(container.textContent).not.toMatch(/%/);
  });
});
