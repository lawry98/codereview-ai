// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { Tabs } from '@/components/ui/tabs';
import PaneTabs, { paneTabs } from '@/components/workspace/PaneTabs';
import type { ReviewedSource } from '@/core/source/reviewed';
import type { WorkspaceSource } from '@/lib/workspace-source';
import { reviewedSource } from '@/test/run-fixtures';

const pullRequest = (reviewed: ReviewedSource | null): WorkspaceSource => ({
  kind: 'github',
  target: { kind: 'github_pr', owner: 'acme', repo: 'projects-api', number: 42 },
  reviewed,
});

function setup(source: WorkspaceSource) {
  render(
    <Tabs value="source">
      <PaneTabs
        tabs={paneTabs(source, true)}
        active="source"
        source={source}
        findings={[]}
        openedFiles={[]}
        running={false}
        wrap
        onWrapChange={() => {}}
        onPress={() => {}}
      />
    </Tabs>,
  );
}

describe('PaneTabs of a pull request', () => {
  it('calls a diff what a demo calls it, with its size and the wrap button', () => {
    setup(pullRequest(reviewedSource()));
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Changes', 'Activity']);
    expect(screen.getByText('7 files')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Wrap long lines' })).toBeInTheDocument();
  });

  it('does not count files that are not listed', () => {
    setup(pullRequest(reviewedSource({ moreFiles: true })));
    expect(screen.getByText('First 7 files')).toBeInTheDocument();
  });

  it.each([
    ['nothing arrived', null],
    ['no file has a diff', reviewedSource({ files: [reviewedSource().files[0]] })],
  ])('stays the list of findings when %s', (_, reviewed) => {
    setup(pullRequest(reviewed));
    expect(screen.getAllByRole('tab')[0]).toHaveTextContent('Findings by file');
    expect(screen.queryByText(/^\d+ files?$/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Wrap long lines' })).not.toBeInTheDocument();
  });
});
