'use client';

import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';

import { recallReview, rememberReview } from '@/components/launch/review-memory';
import { useSnippetReview } from '@/components/launch/use-snippet-review';
import { clearHashFinding, hashFinding } from '@/components/workspace/use-selection';
import { pushReviewPlace, replaceReviewPlace, reviewPlace } from '@/lib/history-place';
import { visitorRefusal } from '@/lib/visitor-errors';
import type { Byok } from '@/core/byok';
import type { DemoExampleSummary } from '@/core/demo/schema';
import type { ReviewMode } from '@/core/events';
import type { ReviewTarget } from '@/core/source/types';
import { buildReviewModel, modelFromAnalysis, runningSnippetModel, type ReviewModel } from '@/lib/review-model';
import { useReviewRun, type UseReviewRun } from '@/lib/use-review-run';
import type { SupportedLanguage } from '@/types';

/** What is reviewed, and the control of the launch screen that asked for it. */
export type ReviewSubject =
  | { origin: 'url'; url: string; target: ReviewTarget; mode: ReviewMode }
  | { origin: 'live'; example: DemoExampleSummary; mode: ReviewMode }
  | { origin: 'replay'; example: DemoExampleSummary; recordingId: string }
  /** The code as it was submitted: the editor may change while the review runs. */
  | { origin: 'snippet'; code: string; language: SupportedLanguage };

export type ReviewOrigin = ReviewSubject['origin'];

export interface ReviewSession {
  id: number;
  /** Names the review in the browser's history. A review started again from its workspace takes the place of the first. */
  place: number;
  subject: ReviewSubject;
  /** `Date.now()` when it was started; null for a replay, which has no elapsed time. */
  startedAt: number | null;
  /** Started again from the workspace, which then stays open while the new attempt starts. */
  fromWorkspace: boolean;
  /** Paid for by the visitor's own key. Only that it was used is kept, never the key. */
  ownKey: boolean;
}

/** A review with something to show. */
export interface ShownReview {
  session: ReviewSession;
  model: ReviewModel;
  shareId: string | null;
  /** Snippets only. */
  improvedCode: string | null;
}

/** A start that was refused before there was anything to show. */
export interface Refusal {
  session: ReviewSession;
  message: string;
  /** No free runs were left. */
  credits: boolean;
  /** It had been accepted, and the visitor went back to the launch screen before it failed: they are doing other things. */
  left: boolean;
}

/**
 * - `starting`: sent, nothing to show yet. `shown`: it has events, or its code is under review.
 * - `refused`: it ended with an error before that. `none`: nothing was started, or it was stopped before that.
 */
type Attempt = 'none' | 'starting' | 'shown' | 'refused';

export interface UseReviewSession {
  run: UseReviewRun;
  /** The control whose review is starting from the launch screen; null once it is on screen or was refused. */
  starting: ReviewSession | null;
  refusal: Refusal | null;
  /** The review to show or to offer as "Back to ...": the latest one, or the one before it if the latest never showed. */
  shown: ShownReview | null;
  /** Whether `shown` is on screen. */
  open: boolean;
  /** A live run or a snippet request is going: another review has to wait. A replay never blocks. */
  busy: boolean;
  /** No free runs were left for the latest request. */
  creditsExhausted: boolean;
  /**
   * Free runs left, from the reply to the review at hand; a new object for each. Null for one that used none (a replay,
   * or a review with the visitor's key) and after a refusal.
   */
  freeRuns: { remaining: number } | null;
  start: (subject: ReviewSubject, byok: Byok | null, options?: { fromWorkspace?: boolean }) => void;
  /** Stops the live run (its partial findings stay) or the snippet request (nothing stays). */
  stop: () => void;
  leave: () => void;
  reopen: () => void;
}

/** For every review of this page load: the page can be left and opened again, and two reviews never share an id. */
let lastId = 0;

/**
 * One review at a time, whichever way it was started. It wraps `useReviewRun` (agent runs and replays) and
 * `useSnippetReview` (pasted code), and decides when a review replaces the launch screen: with its first event, so a
 * refused one never flashes an empty workspace. The last finished review is kept until a new one has something to show,
 * and in this tab's memory while the visitor is on another page.
 *
 * Opening and leaving a review add entries to the browser's history, so Back and Forward go between the two screens.
 *
 * The visitor's key is passed through to the one request and never kept in a session.
 */
export function useReviewSession(): UseReviewSession {
  const run = useReviewRun();
  const snippet = useSnippetReview();
  const [session, setSession] = useState<ReviewSession | null>(null);
  const [kept, setKept] = useState<ShownReview | null>(recallReview);
  const [openId, setOpenId] = useState<number | null>(() =>
    kept !== null && kept.session.place === reviewPlace() ? kept.session.id : null,
  );

  const isSnippet = session?.subject.origin === 'snippet';
  const attempt = session === null ? 'none' : isSnippet ? snippetAttempt(snippet.status) : runAttempt(run);

  const runModel = useMemo(
    () =>
      buildReviewModel({ events: run.events, status: run.status, error: run.error, simulated: run.simulated }),
    [run.events, run.status, run.error, run.simulated],
  );
  const { analysis } = snippet;
  const snippetModel = useMemo(
    () => (analysis === null ? runningSnippetModel() : modelFromAnalysis(analysis)),
    [analysis],
  );

  const latest: ShownReview | null =
    session !== null && (attempt === 'shown' || (attempt === 'starting' && session.fromWorkspace))
      ? {
          session,
          model: isSnippet ? snippetModel : runModel,
          shareId: isSnippet ? null : run.shareId,
          improvedCode: isSnippet ? (analysis?.improvedCode ?? null) : null,
        }
      : null;
  const shown = latest ?? kept;
  const open = shown !== null && shown.session.id === openId;
  useReviewHistory(shown, open, setOpenId);

  const { events, simulated } = run;
  useEffect(() => {
    // A review that is still going ends with this page, so what is kept of it is what it has reported by now.
    const unfinished = shown?.model.phase === 'running' ? { events: isSnippet ? [] : events, simulated } : null;
    rememberReview(shown, unfinished);
  }, [shown, isSnippet, events, simulated]);

  const start: UseReviewSession['start'] = (subject, byok, { fromWorkspace = false } = {}) => {
    // A half-played recording is not worth going back to; a live run cannot be going here (`busy`).
    if (latest !== null && latest.model.phase !== 'running') setKept(latest);
    lastId += 1;
    const id = lastId;
    setSession({
      id,
      place: fromWorkspace && shown !== null ? shown.session.place : id,
      subject,
      startedAt: subject.origin === 'replay' ? null : Date.now(),
      fromWorkspace,
      ownKey: byok !== null,
    });
    setOpenId(id);

    switch (subject.origin) {
      case 'url':
        run.start(subject.url, { byok, mode: subject.mode });
        break;
      case 'live':
        run.start({ demo: subject.example.slug }, { byok, mode: subject.mode });
        break;
      case 'replay':
        run.replayById(subject.recordingId);
        break;
      case 'snippet':
        run.cancel(); // a replay in the background
        snippet.start(subject.code, subject.language, byok);
        break;
    }
  };

  return {
    run,
    starting: attempt === 'starting' && !session?.fromWorkspace ? session : null,
    refusal:
      session !== null && attempt === 'refused'
        ? {
            session,
            message: visitorRefusal(
              (isSnippet ? snippet.error : run.error) ?? 'The review could not be started. Please try again.',
            ),
            credits: isSnippet ? snippet.creditsExhausted : run.creditsExhausted,
            left: openId !== session.id,
          }
        : null,
    shown,
    open,
    busy:
      (run.mode === 'live' && run.status === 'running') ||
      snippet.status === 'starting' ||
      snippet.status === 'running',
    creditsExhausted: run.creditsExhausted || snippet.creditsExhausted,
    freeRuns:
      session === null || attempt !== 'shown' || session.ownKey || session.subject.origin === 'replay'
        ? null
        : isSnippet
          ? (analysis?.rateLimit ?? null)
          : run.credits,
    start,
    stop: isSnippet ? snippet.cancel : run.cancel,
    leave: () => setOpenId(null),
    reopen: () => setOpenId(shown?.session.id ?? null),
  };
}

/**
 * Keeps the address bar's history in step with the screen. An entry of the start page either names the review it shows or
 * is the launch screen; which review that is lives in memory, so an entry whose review is gone is the launch screen too.
 */
function useReviewHistory(shown: ShownReview | null, open: boolean, setOpenId: (id: number | null) => void) {
  const openPlace = open && shown !== null ? shown.session.place : null;

  const entered = useRef(false);
  useEffect(() => {
    if (entered.current) {
      if (openPlace !== reviewPlace()) pushReviewPlace(openPlace);
      return;
    }
    entered.current = true;
    // The page has just been opened: the entry is there already, and may name a review that is not.
    if (openPlace !== reviewPlace()) replaceReviewPlace(openPlace);
    // A reload keeps the finding in the address, not the review it was in. Later than this effect, because Next.js only
    // hears of changes to the address once its own have run.
    if (openPlace === null) queueMicrotask(clearHashFinding);
  }, [openPlace]);

  const onTraverse = useEffectEvent(() => {
    const place = reviewPlace();
    if (place === null && open && hashFinding() !== null) {
      // Not Back or Forward: the visitor wrote another finding into the address of the open review.
      replaceReviewPlace(openPlace);
      return;
    }
    const found = shown !== null && shown.session.place === place;
    if (!found) {
      if (place !== null) replaceReviewPlace(null);
      clearHashFinding();
    }
    setOpenId(found ? shown.session.id : null);
  });
  useEffect(() => {
    const listener = () => onTraverse();
    window.addEventListener('popstate', listener);
    return () => window.removeEventListener('popstate', listener);
  }, []);
}

function runAttempt(run: UseReviewRun): Attempt {
  if (run.events.length > 0) return 'shown';
  if (run.status === 'running') return 'starting';
  return run.error === null ? 'none' : 'refused';
}

function snippetAttempt(status: ReturnType<typeof useSnippetReview>['status']): Attempt {
  switch (status) {
    case 'idle':
      return 'none';
    case 'starting':
      return 'starting';
    case 'error':
      return 'refused';
    default:
      return 'shown';
  }
}
