'use client';

import { ExternalLink } from 'lucide-react';

import { formatTargetLabel, targetUrl } from '@/core/github/url';
import type { ReviewTarget } from '@/core/source/types';
import SimulatedNote from '@/components/review/SimulatedNote';
import { Button } from '@/components/ui/button';
import type { ReviewWorkspaceProps, WorkspaceSource } from '@/components/workspace/ReviewWorkspace';
import { formatDate, formatDateTime, stopReasonNote } from '@/lib/format';
import type { ReviewModel } from '@/lib/review-model';
import { SUPPORTED_LANGUAGES } from '@/types';

/** What was reviewed, where it came from, and the reviewer's summary. */
export function ReviewIdentity({
  model,
  title,
  target,
  source,
  playback,
  saved,
}: Pick<ReviewWorkspaceProps, 'model' | 'title' | 'target' | 'source' | 'playback' | 'saved'>) {
  return (
    <header className="shrink-0 px-4 pt-4 md:px-5">
      <h1
        id="review-title"
        tabIndex={-1}
        className="text-lg font-semibold tracking-[-0.005em] text-balance outline-none [overflow-wrap:anywhere]"
      >
        {title}
      </h1>
      <TargetLine title={title} target={target} source={source} />
      {saved && <SavedLine saved={saved} />}
      {model.simulated && <SimulatedNote kind={playback === 'live' ? 'live' : 'recorded'} className="mt-2.5" />}
      {model.summary !== null && <p className="mt-2.5 [overflow-wrap:anywhere]">{model.summary}</p>}
    </header>
  );
}

function TargetLine({ title, target, source }: { title: string; target: ReviewTarget | null; source: WorkspaceSource }) {
  const lineClasses = 'mt-0.5 text-sm text-muted-foreground';
  if (target === null) {
    if (source.kind !== 'snippet') return null;
    const language = SUPPORTED_LANGUAGES.find(({ value }) => value === source.language);
    return <p className={lineClasses}>{language?.label ?? source.language}</p>;
  }
  const label = formatTargetLabel(target);
  return (
    <p className={`${lineClasses} flex flex-wrap gap-x-3`}>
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
    </p>
  );
}

function SavedLine({ saved }: { saved: NonNullable<ReviewWorkspaceProps['saved']> }) {
  return (
    <p className="mt-0.5 text-sm text-muted-foreground">
      {saved.kind === 'demo'
        ? `Demo recording, ${formatDate(saved.createdAt)}`
        : `Shared run, created ${formatDateTime(saved.createdAt)}.${
            saved.expiresAt === null ? '' : ` Link expires ${formatDate(saved.expiresAt)}.`
          }`}
    </p>
  );
}

/**
 * How a review ended when it did not simply finish: a limit, a failure, a lost connection or the visitor's own Stop.
 * Only a failure interrupts a screen reader, and there is one alert for it.
 */
export function EndNote({ model, onRunAgain }: { model: ReviewModel; onRunAgain: (() => void) | undefined }) {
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
          <p>You stopped this review. There is no final result.</p>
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
