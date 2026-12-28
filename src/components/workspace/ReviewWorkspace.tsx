'use client';

import type { ReviewTarget } from '@/core/source/types';
import SimulatedNote from '@/components/review/SimulatedNote';
import SourcePane from '@/components/source/SourcePane';
import { Button } from '@/components/ui/button';
import type { DemoSourceFile } from '@/lib/demo-source';
import type { ReviewModel } from '@/lib/review-model';
import type { SupportedLanguage } from '@/types';

/** What the source pane has to show. */
export type WorkspaceSource =
  | { kind: 'files'; files: readonly DemoSourceFile[] }
  | { kind: 'files-loading' }
  | { kind: 'files-error' }
  /** The code as it was submitted, never the live editor value. */
  | { kind: 'snippet'; code: string; language: SupportedLanguage; improvedCode: string | null }
  | { kind: 'github'; target: ReviewTarget }
  | { kind: 'none' };

export interface ReviewWorkspaceProps {
  model: ReviewModel;
  title: string;
  /** Null for a snippet, and for an old recording that did not save one. */
  target: ReviewTarget | null;
  source: WorkspaceSource;
  /** How the events on screen are being produced. */
  playback: 'live' | 'replay' | 'saved';
  replaySpeed?: number;
  /**
   * `Date.now()` in the browser when the live run or snippet request was started, for the elapsed time
   * (`useElapsed`). It comes from the page, so the clock goes on when the workspace is left and opened again. Absent or
   * null: no elapsed time (replays and saved runs).
   */
  startedAt?: number | null;
  shareId: string | null;
  /** `/r/[id]` only. */
  saved?: { kind: 'demo' | 'shared'; createdAt: string; expiresAt: string | null };
  actions: {
    newReview: { label: string; onClick?: () => void; href?: string };
    /** A live run, or a snippet request that can be aborted. */
    onStop?: () => void;
    /** A replay. */
    onSkip?: () => void;
    onReplay?: () => void;
    onRunAgain?: () => void;
    /** A snippet. */
    onEditCode?: () => void;
  };
}

/** STUB (phase A): the contract with just enough markup to build and test against. B1 replaces the body. */
export default function ReviewWorkspace({ model, title, source, playback, actions }: ReviewWorkspaceProps) {
  const { newReview } = actions;
  return (
    <div data-phase={model.phase} className="grid lg:grid-cols-[var(--sheet-w)_minmax(0,1fr)]">
      <aside aria-label="Review summary" className="space-y-3 p-5">
        {newReview.href !== undefined ? (
          <Button asChild variant="quiet" size="sm">
            <a href={newReview.href}>{newReview.label}</a>
          </Button>
        ) : (
          <Button type="button" variant="quiet" size="sm" onClick={newReview.onClick}>
            {newReview.label}
          </Button>
        )}
        {actions.onStop && model.phase === 'running' && (
          <Button type="button" variant="outline" size="sm" onClick={actions.onStop}>
            Stop
          </Button>
        )}
        {actions.onSkip && model.phase === 'running' && (
          <Button type="button" variant="outline" size="sm" onClick={actions.onSkip}>
            Skip to results
          </Button>
        )}
        {actions.onReplay && model.phase !== 'running' && (
          <Button type="button" variant="quiet" size="sm" onClick={actions.onReplay}>
            Replay
          </Button>
        )}
        <h1 tabIndex={-1} className="text-lg font-semibold">
          {title}
        </h1>
        {model.simulated && <SimulatedNote kind={playback === 'live' ? 'live' : 'recorded'} />}
        {model.live && <p>{model.live.label}</p>}
        {model.summary && <p>{model.summary}</p>}
        {model.failure && <p role="alert">{model.failure.message}</p>}
        <ul aria-label="Findings">
          {model.kept.map(({ finding }) => (
            <li key={finding.id} data-finding-id={finding.id}>
              <a href={`#${finding.id}`}>{finding.issue}</a>
            </li>
          ))}
        </ul>
      </aside>
      <SourcePane source={source} findings={model.kept} openedFiles={model.openedFiles} running={model.live !== null} />
    </div>
  );
}
