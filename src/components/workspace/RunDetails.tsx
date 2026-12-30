import type { ReactNode } from 'react';

import type { RunEventOf } from '@/core/events';
import { Disclosure } from '@/components/ui/disclosure';
import type { ReviewWorkspaceProps } from '@/components/workspace/ReviewWorkspace';
import {
  formatCost,
  formatDate,
  formatDateTime,
  formatDuration,
  formatNumber,
  formatUsage,
  pluralise,
  PROVIDER_NAMES,
  scoreBand,
} from '@/lib/format';
import { judgedScore, type ReviewModel } from '@/lib/review-model';

const ENDINGS: Readonly<Record<NonNullable<RunEventOf<'done'>['stopReason']>, string>> = {
  finished: 'Finished',
  step_limit: 'Step limit reached',
  tool_call_limit: 'Tool-call limit reached',
  token_limit: 'Token limit reached',
  time_limit: 'Time limit reached',
  no_tool_call: 'The model stopped calling tools',
};

const SANDBOXES: Readonly<Record<NonNullable<RunEventOf<'done'>['sandbox']>, string>> = {
  docker: 'Run in a Docker sandbox.',
  vercel: 'Run in a Vercel sandbox.',
  off: 'Proofs did not run: no sandbox was available.',
};

/** Who reviewed and what it took. Closed at first; only facts the run reported. Renders nothing while it runs. */
export default function RunDetails({
  model,
  saved,
  notSaved = false,
  listed = null,
}: {
  model: ReviewModel;
  /** Whether it is among the reviews of the account. Null without one. */
  listed?: ReactNode;
} & Pick<ReviewWorkspaceProps, 'saved' | 'notSaved'>) {
  if (model.phase === 'running') return null;
  const { done, reviewer, tally, multiAgent, usage, costUsd } = model;
  const score = judgedScore(model);

  const rows: [string, ReactNode][] = [];
  if (reviewer !== null) {
    rows.push(['Provider', PROVIDER_NAMES[reviewer.provider] ?? reviewer.provider]);
    rows.push(['Model', <code key="model" className="font-mono">{reviewer.model}</code>]);
  }
  if (model.timeline !== null) rows.push(['Mode', multiAgent ? 'Multi-agent' : 'Single agent']);
  if (done !== null) {
    rows.push(['Duration', formatDuration(done.durationMs)]);
    if (done.steps !== undefined) rows.push(['Steps', formatNumber(done.steps)]);
  }
  if (usage !== null) rows.push(['Tokens', formatUsage(usage)]);
  if (costUsd !== null) rows.push(['Cost', `${formatCost(costUsd)} at list price`]);
  if (done?.stopReason !== undefined) rows.push(['Ended', ENDINGS[done.stopReason] ?? done.stopReason]);
  if (multiAgent) {
    rows.push(['Reported', formatNumber(tally.reported)]);
    rows.push(['Merged', formatNumber(tally.merged)]);
    rows.push(['Dropped', formatNumber(tally.dropped)]);
    rows.push(['Kept', formatNumber(tally.kept)]);
  }
  if (done?.sandbox !== undefined) rows.push(['Proofs', SANDBOXES[done.sandbox] ?? done.sandbox]);
  if (score !== null) rows.push(['Score', `${score} of 10, ${scoreBand(score).toLowerCase()}`]);
  if (saved !== undefined) {
    rows.push(['Recorded', formatDateTime(saved.createdAt)]);
    if (saved.expiresAt !== null) rows.push(['Link expires', formatDate(saved.expiresAt)]);
  }
  if (notSaved) rows.push(['Link', 'Not saved. This review is only in this tab.']);
  if (listed !== null) rows.push(['Your reviews', listed]);
  if (rows.length === 0) return null;

  const meta =
    done === null
      ? undefined
      : [formatDuration(done.durationMs), done.steps !== undefined && pluralise(done.steps, 'step')]
          .filter(Boolean)
          .join(', ');

  return (
    <Disclosure summary="Run details" meta={meta}>
      <dl className="grid gap-y-1 pt-0.5 pr-2 pb-2 pl-[26px] text-sm">
        {rows.map(([term, value]) => (
          <div key={term} className="grid grid-cols-[6.5rem_minmax(0,1fr)]">
            <dt className="text-muted-foreground">{term}</dt>
            <dd className="[overflow-wrap:anywhere]">{value}</dd>
          </div>
        ))}
      </dl>
    </Disclosure>
  );
}
