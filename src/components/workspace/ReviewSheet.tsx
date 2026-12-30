'use client';

import { ExternalLink } from 'lucide-react';

import type { ReviewTarget } from '@/core/source/types';
import SimulatedNote from '@/components/review/SimulatedNote';
import { Button } from '@/components/ui/button';
import ReviewSummary from '@/components/workspace/ReviewSummary';
import type { ReviewWorkspaceProps, WorkspaceSource } from '@/components/workspace/ReviewWorkspace';
import { formatDate, stopReasonNote } from '@/lib/format';
import type { ReviewModel } from '@/lib/review-model';
import { targetLabel, targetUrl } from '@/lib/source-links';
import { SUPPORTED_LANGUAGES } from '@/types';

/** What was reviewed, where it came from, and the reviewer's summary. */
export function ReviewIdentity({
  model,
  title,
  target,
  source,
  playback,
  saved,
  isOwn = false,
}: Pick<ReviewWorkspaceProps, 'model' | 'title' | 'target' | 'source' | 'playback' | 'saved'> & {
  /** Somebody opened their own review, not one that was shared with them. */
  isOwn?: boolean;
}) {
  const pullRequest = source.kind === 'github' ? (source.reviewed?.title ?? null) : null;
  return (
    <header className="shrink-0 px-4 pt-4 md:px-5">
      <h1
        id="review-title"
        tabIndex={-1}
        className="text-lg font-semibold tracking-[-0.005em] text-balance outline-none [overflow-wrap:anywhere]"
      >
        {title}
      </h1>
      {/* The number says which one, the title what it is about. */}
      {pullRequest !== null && (
        <p data-pull-request-title className="mt-0.5 line-clamp-2 text-base text-foreground-soft [overflow-wrap:anywhere]">
          {pullRequest}
        </p>
      )}
      <p className="mt-0.5 flex flex-wrap gap-x-3 text-sm text-muted-foreground empty:hidden">
        <Target title={title} target={target} source={source} />
        {saved && <span>{savedText(saved, isOwn)}</span>}
      </p>
      {model.simulated && <SimulatedNote kind={playback === 'live' ? 'live' : 'recorded'} className="mt-2.5" />}
      {model.summary !== null && <ReviewSummary summary={model.summary} />}
    </header>
  );
}

function Target({ title, target, source }: { title: string; target: ReviewTarget | null; source: WorkspaceSource }) {
  if (target === null) {
    if (source.kind !== 'snippet') return null;
    const language = SUPPORTED_LANGUAGES.find(({ value }) => value === source.language);
    return <span>{language?.label ?? source.language}</span>;
  }
  const label = targetLabel(target);
  return (
    <>
      {/* The title already is the label for a GitHub review: say it once. */}
      {label !== title && <code className="font-mono text-[0.96em] [overflow-wrap:anywhere]">{label}</code>}
      {target.kind !== 'demo' && (
        <Button asChild variant="link" size="sm">
          <a href={targetUrl(target)} target="_blank" rel="noopener noreferrer">
            {target.kind === 'github_pr' ? 'Open pull request' : 'Open repository'}
            <ExternalLink aria-hidden />
            <span className="sr-only">on GitHub, in a new tab</span>
          </a>
        </Button>
      )}
    </>
  );
}

/** The day it was made. The exact time is in the run details. */
function savedText({ kind, createdAt, expiresAt }: NonNullable<ReviewWorkspaceProps['saved']>, isOwn: boolean): string {
  if (kind === 'demo') return `Demo recording, ${formatDate(createdAt)}`;
  // For its owner more ends than the link: the findings and the notes go with it.
  const end = expiresAt === null ? '' : `, ${isOwn ? 'kept until' : 'link expires'} ${formatDate(expiresAt)}`;
  return `${isOwn ? 'Your review' : 'Shared run'}, ${formatDate(createdAt)}${end}`;
}

/**
 * How a review ended when it did not simply finish: a limit, a failure, a lost connection or the visitor's own Stop.
 * Only a failure interrupts a screen reader, and there is one alert for it.
 */
export function EndNote({
  model,
  playback,
  onRunAgain,
}: {
  model: ReviewModel;
  playback: ReviewWorkspaceProps['playback'];
  onRunAgain: (() => void) | undefined;
}) {
  const boxClasses = 'mx-4 mt-3.5 shrink-0 border-y border-border py-3 text-sm [overflow-wrap:anywhere] md:mx-5';
  const runAgain = onRunAgain && (
    <Button type="button" size="sm" className="mt-2.5" onClick={onRunAgain}>
      Run again
    </Button>
  );

  switch (model.phase) {
    case 'stopped_early': {
      const note = stopReasonNote(model.done?.stopReason);
      return note === null ? null : <p className={boxClasses}>{note}</p>;
    }
    case 'cancelled':
      return (
        <div className={boxClasses}>
          {/* By Stop, or because the visitor went to another page. */}
          <p>
            {playback === 'live'
              ? 'This review was stopped before it finished. There is no final result.'
              : 'The replay stopped before its end. Replay plays all of it again.'}
          </p>
          {runAgain}
        </div>
      );
    case 'failed':
    case 'interrupted': {
      if (model.failure === null) return null;
      const { message, code, retryable } = model.failure;
      return (
        <div role="alert" className={boxClasses}>
          <p className="text-base font-semibold text-fail">
            {model.phase === 'failed' ? 'Review failed' : 'Review interrupted'}
          </p>
          <p className="mt-0.5">{message}</p>
          {code !== null && (
            <p className="mt-1 text-xs text-muted-foreground">
              Error code: <code className="font-mono">{code}</code>
            </p>
          )}
          {retryable && runAgain}
        </div>
      );
    }
    default:
      return null;
  }
}
