'use client';

import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';

import { recallReview, rememberReview, type Unfinished } from '@/components/launch/review-memory';
import { useSnippetReview } from '@/components/launch/use-snippet-review';
import { clearHashFinding, hashFinding } from '@/components/workspace/use-selection';
import { openAddressOfEntry, pushReviewPlace, replaceReviewPlace, reviewPlace } from '@/lib/history-place';
import { visitorRefusal } from '@/lib/visitor-errors';
import type { Byok } from '@/core/byok';
import type { DemoExampleSummary } from '@/core/demo/schema';
import type { ReviewMode } from '@/core/events';
import type { ReviewedSource } from '@/core/source/reviewed';
import type { ReviewTarget } from '@/core/source/types';
import { buildReviewModel, modelFromAnalysis, runningSnippetModel, type ReviewModel } from '@/lib/review-model';
import { sharePath } from '@/lib/run-protocol';
import { useReviewRun, type ReviewRunState, type UseReviewRun } from '@/lib/use-review-run';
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
  saved: ReviewRunState['saved'];
  /** What was reviewed at a public GitHub target; null until it has arrived. */
  reviewed: ReviewedSource | null;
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
  /** What is on screen has the address of its own page: it is a finished review that is saved. */
  atOwnAddress: boolean;
  /** The address names a saved review that is not in memory: its own page is on its way, so this one has nothing to show. */
  passing: boolean;
}

const SNIPPET_BUSY: ReadonlySet<ReturnType<typeof useSnippetReview>['status']> = new Set(['starting', 'running']);

/** For every review of this page load: the page can be left and opened again, and two reviews never share an id. */
let lastId = 0;

/**
 * One review at a time, whichever way it was started. It wraps `useReviewRun` (agent runs and replays) and
 * `useSnippetReview` (pasted code), and decides when a review replaces the launch screen: with its first event, so a
 * refused one never flashes an empty workspace. The last finished review is kept until a new one has something to show,
 * and in this tab's memory while the visitor is on another page.
 *
 * Opening and leaving a review add entries to the browser's history, so Back and Forward go between the two screens. A
 * finished review that is saved takes the address of its own page, so a reload keeps it.
 *
 * The visitor's key is passed through to the one request and never kept in a session.
 */
export function useReviewSession(): UseReviewSession {
  const run = useReviewRun();
  const snippet = useSnippetReview();
  const [session, setSession] = useState<ReviewSession | null>(null);
  const [kept, setKept] = useState<ShownReview | null>(() => recallReview(stoppedModel));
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
          saved: isSnippet ? null : run.saved,
          reviewed: isSnippet ? null : run.source,
          improvedCode: isSnippet ? (analysis?.improvedCode ?? null) : null,
        }
      : null;
  const shown = latest ?? kept;
  const open = shown !== null && shown.session.id === openId;
  const busy = (run.mode === 'live' && run.status === 'running') || SNIPPET_BUSY.has(snippet.status);
  const address = open && shown !== null ? addressOf(shown) : START;
  const passing = useReviewHistory({ shown, open, address }, busy, setOpenId);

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
    busy,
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
    atOwnAddress: address !== START,
    passing,
  };
}

/** A review that ended because its page was left. Pasted code has no events. */
function stoppedModel({ events, simulated }: Unfinished): ReviewModel {
  if (events.length === 0) return { ...runningSnippetModel(), phase: 'cancelled', live: null };
  return buildReviewModel({ events, status: 'idle', error: null, simulated });
}

/** Where the launch screen is, and every review without a page of its own. */
const START = '/';

/**
 * The address of a review: its own page once it is finished and any server can find it there, else the start page's. A
 * review that failed or was stopped keeps the start page's: what helps after a reload there is to try again.
 */
function addressOf({ session, model, shareId, saved }: ShownReview): string {
  if (model.phase !== 'done' && model.phase !== 'stopped_early') return START;
  if (session.subject.origin === 'replay') return shareId === null ? START : sharePath(shareId);
  return saved !== null && saved !== 'not_saved' && saved.durable ? sharePath(saved.id) : START;
}

/**
 * Keeps the address bar and its history in step with the screen. An entry either names the review it shows or is the
 * launch screen; which review that is lives in memory. The address of a saved review changes in place, without a request:
 * this page goes on showing it, and only a reload, or a step to an entry whose review is no longer in memory, opens the
 * review's own page.
 *
 * Returns whether that page is on its way since this one was opened.
 */
function useReviewHistory(
  { shown, open, address }: { shown: ShownReview | null; open: boolean; address: string },
  busy: boolean,
  setOpenId: (id: number | null) => void,
): boolean {
  const router = useRouter();
  const pathname = usePathname();
  const openPlace = open && shown !== null ? shown.session.place : null;

  const entered = useRef(false);
  useEffect(() => {
    const first = !entered.current;
    entered.current = true;
    if (openPlace !== reviewPlace()) {
      // When the page has just been opened the entry is there already, and may name a review that is not.
      if (first) replaceReviewPlace(openPlace);
      else pushReviewPlace(openPlace, address);
    } else if (openPlace !== null && window.location.pathname !== address) {
      replaceReviewPlace(openPlace, address);
    }
    // A reload keeps the finding in the address, not the review it was in. Later than this effect, because Next.js only
    // hears of changes to the address once its own have run.
    if (first && openPlace === null && window.location.pathname === START) queueMicrotask(clearHashFinding);
  }, [openPlace, address]);

  const onTraverse = useEffectEvent(() => {
    const place = reviewPlace();
    if (place === null && open && hashFinding() !== null && window.location.pathname === address) {
      // Not Back or Forward: the visitor wrote another finding into the address of the open review.
      replaceReviewPlace(openPlace);
      return;
    }
    if (shown !== null && shown.session.place === place) {
      // The review may have been saved, or started again, since this entry was made.
      if (open && window.location.pathname !== address) replaceReviewPlace(place, address);
      setOpenId(shown.session.id);
      return;
    }
    // Not in memory. Its own page may have it, but opening that would end a review that is still going here.
    if (busy && window.location.pathname !== START) replaceReviewPlace(null, START);
    else if (place !== null) replaceReviewPlace(null);
    if (window.location.pathname === START) clearHashFinding();
    setOpenId(null);
  });
  useEffect(() => {
    const listener = () => onTraverse();
    window.addEventListener('popstate', listener);
    return () => window.removeEventListener('popstate', listener);
  }, []);

  // The way to the start page (the name of the app, in the header) leads to this page, which is there already: Next.js
  // only makes an entry that names no review.
  const leaveForStart = useEffectEvent(() => {
    if (open) setOpenId(null);
  });
  useEffect(() => {
    if (pathname === START && reviewPlace() === null) leaveForStart();
  }, [pathname]);
  // From a review that has the same address there is no new path to notice, only the press that Next.js has taken over.
  useEffect(() => {
    const listener = ({ defaultPrevented, target }: MouseEvent) => {
      const link = target instanceof Element ? target.closest('a') : null;
      if (defaultPrevented && link?.getAttribute('href') === START) leaveForStart();
    };
    document.addEventListener('click', listener);
    return () => document.removeEventListener('click', listener);
  }, []);

  // Any other address names a saved review. When it is not in memory there is nothing to show for it here, so its own page
  // is opened. Later than this effect: Next.js may still have to deal with the step that led here, and would drop this
  // one for it.
  useEffect(() => {
    if (openPlace !== null || window.location.pathname === START) return;
    const timer = setTimeout(() => openAddressOfEntry(router.replace));
    return () => clearTimeout(timer);
  }, [router, pathname, openPlace]);

  const [enteredElsewhere] = useState(openPlace === null && pathname !== START);
  return enteredElsewhere && openPlace === null && pathname !== START;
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
