// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import AnalysisResults from '@/components/AnalysisResults';
import type { AnalysisFinding, AnalysisResponse } from '@/types';

function finding(overrides: Partial<AnalysisFinding> & Pick<AnalysisFinding, 'id' | 'category'>): AnalysisFinding {
  return {
    severity: 'warning',
    file: null,
    line: null,
    endLine: null,
    issue: `Issue ${overrides.id}`,
    suggestion: `Suggestion ${overrides.id}`,
    fixedCode: null,
    ...overrides,
  };
}

function analysis(overrides: Partial<AnalysisResponse> = {}): AnalysisResponse {
  return {
    summary: 'Two bugs and one security problem.',
    overallScore: 4,
    improvedCode: null,
    findings: [
      finding({ id: 'f1', category: 'bug', severity: 'critical', line: 3, issue: 'Off-by-one in loop bound' }),
      finding({ id: 'f2', category: 'security', file: 'src/db.ts', line: 10, endLine: 14, issue: 'SQL injection' }),
      finding({ id: 'f3', category: 'bug', severity: 'info', issue: 'Unused variable' }),
      finding({ id: 'f4', category: 'best_practice', severity: 'info', issue: 'Prefer const' }),
    ],
    simulated: false,
    provider: 'anthropic',
    model: 'claude-opus-5-5',
    ...overrides,
  };
}

/** The category card whose title is `title` (the closest `data-slot="card"` ancestor). */
function card(title: string): HTMLElement {
  const element = screen.getByText(title, { selector: 'span' }).closest<HTMLElement>('[data-slot="card"]');
  if (!element) throw new Error(`No card titled ${title}`);
  return element;
}

describe('AnalysisResults', () => {
  it('groups flat findings into the five category cards', () => {
    render(<AnalysisResults analysis={analysis()} />);

    const bugs = card('Bugs');
    expect(within(bugs).getByText('2 issues')).toBeInTheDocument();
    expect(within(bugs).getByText('Off-by-one in loop bound')).toBeInTheDocument();
    expect(within(bugs).getByText('Unused variable')).toBeInTheDocument();
    expect(within(bugs).queryByText('SQL injection')).not.toBeInTheDocument();

    const security = card('Security');
    expect(within(security).getByText('1 issue')).toBeInTheDocument();
    expect(within(security).getByText('SQL injection')).toBeInTheDocument();

    expect(within(card('Best Practices')).getByText('Prefer const')).toBeInTheDocument();
    expect(within(card('Performance')).getByText('No issues ✓')).toBeInTheDocument();
    expect(within(card('Refactoring')).getByText('No issues ✓')).toBeInTheDocument();
  });

  it('shows the file and line range when a finding has them', () => {
    render(<AnalysisResults analysis={analysis()} />);

    expect(within(card('Bugs')).getByText('Line 3')).toBeInTheDocument();
    const security = card('Security');
    expect(within(security).getByText('src/db.ts')).toBeInTheDocument();
    expect(within(security).getByText('Lines 10–14')).toBeInTheDocument();
    // f3 has neither file nor line, so the Bugs card shows exactly one location badge.
    expect(within(card('Bugs')).queryAllByText(/^Lines? \d/)).toHaveLength(1);
  });

  it('labels simulated results with a Simulated badge', () => {
    render(<AnalysisResults analysis={analysis({ simulated: true, provider: 'mock', model: 'mock-1' })} />);

    expect(screen.getByText('Simulated')).toBeInTheDocument();
    expect(screen.getByText(/results are illustrative only/i)).toBeInTheDocument();
    expect(screen.queryByText(/Reviewed by/)).not.toBeInTheDocument();
  });

  it('shows no Simulated badge for real provider results', () => {
    render(<AnalysisResults analysis={analysis()} />);

    expect(screen.queryByText('Simulated')).not.toBeInTheDocument();
    expect(screen.getByText(/Reviewed by anthropic/)).toBeInTheDocument();
    expect(screen.getByText('claude-opus-5-5')).toBeInTheDocument();
  });

  it('renders the score and summary', () => {
    render(<AnalysisResults analysis={analysis()} />);

    expect(screen.getByText('Two bugs and one security problem.')).toBeInTheDocument();
    expect(screen.getByText('Needs Improvement')).toBeInTheDocument();
  });
});
