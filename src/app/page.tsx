'use client';

import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';

import { creditsTone, useCredits } from '@/components/CreditsNotice';
import LaunchScreen, { type LaunchInputs } from '@/components/launch/LaunchScreen';
import { SNIPPET_EDITOR_ID } from '@/components/launch/SnippetEditor';
import { peekPendingStart, takePendingStart, watchPendingStart } from '@/components/launch/pending-start';
import { recallInputs, rememberInputs, type StartInputs } from '@/components/launch/review-memory';
import { useAccountStart } from '@/components/launch/use-account-start';
import { DEFAULT_EXAMPLE_SLUG, useDemoExamples } from '@/components/launch/use-demo-examples';
import {
  useReviewSession,
  type ReviewOrigin,
  type ReviewSubject,
  type ShownReview,
} from '@/components/launch/use-review-session';
import { preloadRunReader } from '@/lib/use-review-run';
import { visitorFailure } from '@/lib/visitor-errors';
import { useDemoSource, type UseDemoSource } from '@/components/source/use-demo-source';
import ReviewWorkspace, { preloadWorkspace, useWorkspaceIsThere } from '@/components/workspace/LazyReviewWorkspace';
import type { WorkspaceSource } from '@/components/workspace/ReviewWorkspace';
import type { DemoExampleSummary } from '@/core/demo/schema';
import { formatTargetLabel, parseGitHubUrl } from '@/core/github/url';
import type { ReviewedSource } from '@/core/source/reviewed';
import type { ReviewTarget } from '@/core/source/types';
import { COARSE_POINTER_QUERY, matchesQuery } from '@/hooks/use-media-query';
import { exampleName } from '@/lib/demo-examples';
import { pluralise } from '@/lib/format';
import { notify } from '@/lib/notify';
import { reviewTitle, START_TITLE } from '@/lib/page-titles';
import type { PlantedBugs } from '@/lib/planted-bugs';
import type { ReviewModel } from '@/lib/review-model';
import { whenIdle } from '@/lib/when-idle';

const INITIAL_INPUTS: StartInputs = {
  inputMode: 'target',
  url: '',
  code: '',
  language: 'javascript',
  exampleSlug: DEFAULT_EXAMPLE_SLUG,
  reviewMode: null,
  byok: null,
};

/** What another page asked for, as if it had been entered here. */
function askedInputs(): Partial<StartInputs> {
  const asked = peekPendingStart();
  return asked === null ? {} : { inputMode: 'target', url: asked.url, reviewMode: asked.mode };
}

/** From this many free runs left, a review says so when it starts to use one. */
const FEW_FREE_RUNS = 2;

/**
 * Home: the launch screen (a GitHub URL, a bundled example or pasted code), which the review workspace replaces in
 * place once a review has something to show. "New review" and the browser's Back come back here with every input kept,
 * and the last review stays in memory behind "Back to ...", also while the visitor is on another page of the app.
 *
 * The visitor's own API key (BYOK) lives only in this page's state: it is passed to each live run or snippet review and
 * never written to storage, the URL or the DOM. The free runs left are read again after every request that may have
 * used one. The multi-agent switch is page state too: on every load it is off, or as the account of the visitor says,
 * and it is sent only with live agent runs.
 *
 * Another page can ask for a review here (`pending-start.ts`). No address can.
 */
export default function Home() {
  const [inputs, setInputs] = useState<StartInputs>(() => ({ ...(recallInputs() ?? INITIAL_INPUTS), ...askedInputs() }));
  useEffect(() => rememberInputs(inputs), [inputs]);
  const updateInputs = (change: Partial<StartInputs>) => setInputs((current) => ({ ...current, ...change }));
  const { byok, exampleSlug } = inputs;
  const { account, watch: accountWatch } = useAccountStart();
  const reviewMode = inputs.reviewMode ?? account?.reviewMode ?? 'single-agent';

  const review = useReviewSession();
  const { run, shown, refusal, busy } = review;
  // The first view has no review, so its screen comes later. It is there long before a review has something to show; on a
  // slow line this screen stays, with the review still starting.
  useEffect(
    () =>
      whenIdle(() => {
        void preloadWorkspace();
        preloadRunReader();
      }),
    [],
  );
  const workspaceIsThere = useWorkspaceIsThere();
  const open = review.open && workspaceIsThere;
  const starting = review.starting ?? (review.open && !workspaceIsThere ? (shown?.session ?? null) : null);
  const examples = useDemoExamples();
  const [knownCredits] = useState(() => peekPendingStart()?.credits ?? null);
  const { credits: status, refresh: refreshCredits } = useCredits(knownCredits);

  const selected =
    exampleSlug === null
      ? null
      : (examples.examples.find((example) => example.slug === exampleSlug) ?? examples.examples[0] ?? null);
  const shownExample = shown === null ? null : exampleOf(shown.session.subject);
  // One source at a time: the example under review, or the one in view on the launch screen.
  const source = useDemoSource(open ? (shownExample?.slug ?? null) : (selected?.slug ?? null));

  // A live request (finished, failed, refused or stopped) may have used a free run: read the count once it settles.
  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && !busy) void refreshCredits();
    wasBusy.current = busy;
  }, [busy, refreshCredits]);

  const credits = status ?? run.credits;
  const creditsExhausted =
    creditsTone({ credits, byokActive: false, exhausted: review.creditsExhausted }) === 'exhausted';
  /**
   * Whether a live review can only start with the visitor's own key. It is asked when they press the button: free runs
   * come back at midnight UTC, and this page may have been open for longer than that.
   */
  const needsKey = () =>
    creditsExhausted && byok === null && status !== null && Date.now() < Date.parse(status.resetAt);
  useFewRunsToast(review.freeRuns);

  const rootRef = useRef<HTMLDivElement>(null);
  useFocusHandover(rootRef, {
    openId: open ? (shown?.session.id ?? null) : null,
    refused:
      refusal === null
        ? null
        : { id: refusal.session.id, origin: refusal.session.subject.origin, left: refusal.left },
    hasReview: shown !== null,
  });

  usePageTitle(review.atOwnAddress && shown !== null ? reviewTitle(titleOf(shown.session.subject)) : START_TITLE);

  const [keyRequest, setKeyRequest] = useState<object | null>(null);

  /** `byok` is read here and not kept with the review, so a forgotten key is never used again. */
  const begin = (subject: ReviewSubject, fromWorkspace = false) => {
    void preloadWorkspace();
    if (subject.origin !== 'replay' && !fromWorkspace && needsKey()) {
      // The server would only refuse. The key is the way on, so the button leads there.
      setKeyRequest({});
      return;
    }
    // The switch keeps saying how this review was started, also if the account's default arrives only now.
    if (subject.origin === 'url' || subject.origin === 'live') updateInputs({ reviewMode: subject.mode });
    review.start(subject, byok, { fromWorkspace });
  };

  const showPending = useEffectEvent(() => {
    review.leave();
    updateInputs(askedInputs());
  });
  const beginPending = useEffectEvent(() => {
    const asked = takePendingStart();
    if (asked === null) return;
    launchControl(rootRef.current, 'url')?.closest('form')?.querySelector<HTMLElement>('[type="submit"]')?.focus();
    if (!busy) begin({ origin: 'url', url: asked.url, target: parseGitHubUrl(asked.url), mode: asked.mode });
  });
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A moment later: the page's own entry in the browser's history has to be there first, and in development React runs
    // this effect twice.
    const beginSoon = () => {
      clearTimeout(timer);
      timer = setTimeout(() => beginPending());
    };
    if (peekPendingStart() !== null) beginSoon();
    const stop = watchPendingStart(() => {
      showPending();
      beginSoon();
    });
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, []);

  const reviewTarget = (url: string, target: ReviewTarget) => begin({ origin: 'url', url, target, mode: reviewMode });
  const reviewCode = () => begin({ origin: 'snippet', code: inputs.code, language: inputs.language });
  const runExample = (example: DemoExampleSummary) => begin({ origin: 'live', example, mode: reviewMode });
  const replayExample = (example: DemoExampleSummary) => {
    if (example.recordingId !== null) begin({ origin: 'replay', example, recordingId: example.recordingId });
  };

  const again = (subject: ReviewSubject) => {
    // The launch screen shows what is being tried, in case this attempt is refused.
    updateInputs(inputsOf(subject));
    begin(subject, true);
  };

  const editCode = (submitted: string) => {
    // What is in the editor now wins: it may have changed since this review started.
    updateInputs({ inputMode: 'snippet', code: inputs.code || submitted });
    review.leave();
  };

  const stopStarting = () => {
    const origin = starting?.subject.origin;
    review.stop();
    if (origin) launchControl(rootRef.current, origin)?.focus();
  };

  if (review.passing) {
    return (
      <p role="status" className="sr-only">
        Opening the review
      </p>
    );
  }

  return (
    <div ref={rootRef}>
      {accountWatch}
      {open && shown !== null ? (
        <OpenReview
          shown={shown}
          source={source}
          run={run}
          onLeave={review.leave}
          onStop={review.stop}
          onEditCode={editCode}
          onAgain={() => again(shown.session.subject)}
        />
      ) : (
        <LaunchScreen
          inputs={{ ...inputs, reviewMode }}
          urlHint={account?.hint ?? null}
          onInputsChange={updateInputs}
          examples={examples}
          example={selected}
          source={source}
          credits={credits}
          creditsExhausted={creditsExhausted}
          keyRequest={keyRequest}
          starting={starting}
          refusal={refusal}
          busy={busy}
          back={
            shown === null || starting !== null
              ? null
              : {
                  label: labelOf(shown.session.subject),
                  onOpen: review.reopen,
                  running:
                    shown.model.phase === 'running'
                      ? { startedAt: shown.session.startedAt, onStop: busy ? review.stop : null }
                      : null,
                  outcome: outcomeOf(shown.model),
                }
          }
          onReviewTarget={reviewTarget}
          onReviewCode={reviewCode}
          onReplayExample={replayExample}
          onRunExample={runExample}
          onStop={stopStarting}
        />
      )}
    </div>
  );
}

function OpenReview({
  shown,
  source,
  run,
  onLeave,
  onStop,
  onEditCode,
  onAgain,
}: {
  shown: ShownReview;
  source: UseDemoSource;
  run: { skipToEnd: () => void };
  onLeave: () => void;
  onStop: () => void;
  onEditCode: (submitted: string) => void;
  onAgain: () => void;
}) {
  const { session, shareId, saved, reviewed, improvedCode } = shown;
  const { subject, startedAt } = session;
  const { failure, phase } = shown.model;
  const { body, status } = source;
  const model = useMemo(
    () => (failure === null ? shown.model : { ...shown.model, failure: visitorFailure(failure) }),
    [shown.model, failure],
  );
  const workspaceSource = useMemo(
    () => sourceOf(subject, { body, status }, { reviewed, improvedCode }),
    [subject, body, status, reviewed, improvedCode],
  );
  const replaying = subject.origin === 'replay';
  const unfinished = phase === 'interrupted' || phase === 'cancelled' || (phase === 'failed' && failure?.retryable);

  return (
    <ReviewWorkspace
      model={model}
      title={titleOf(subject)}
      target={targetOf(subject)}
      source={workspaceSource}
      playback={replaying ? 'replay' : 'live'}
      startedAt={startedAt}
      shareId={shareId}
      notSaved={saved === 'not_saved'}
      inHistory={saved !== null && saved !== 'not_saved' ? saved.inHistory : undefined}
      planted={plantedOf(subject)}
      actions={{
        newReview: { label: 'New review', onClick: onLeave },
        onStop: replaying ? undefined : onStop,
        onSkip: replaying ? run.skipToEnd : undefined,
        onReplay: replaying ? onAgain : undefined,
        onRunAgain: !replaying && unfinished ? onAgain : undefined,
        onEditCode: subject.origin === 'snippet' ? () => onEditCode(subject.code) : undefined,
      }}
    />
  );
}

/* ---- What is under review ------------------------------------------------------------------------------------------ */

function exampleOf(subject: ReviewSubject): DemoExampleSummary | null {
  return subject.origin === 'live' || subject.origin === 'replay' ? subject.example : null;
}

function targetOf(subject: ReviewSubject): ReviewTarget | null {
  if (subject.origin === 'url') return subject.target;
  const example = exampleOf(subject);
  return example === null ? null : { kind: 'demo', slug: example.slug };
}

/** The heading of the workspace. An example has one name everywhere: the one it has in the list. */
function titleOf(subject: ReviewSubject): string {
  if (subject.origin === 'url') return formatTargetLabel(subject.target);
  return subject.origin === 'snippet' ? 'Your code' : exampleName(subject.example);
}

/** What "Back to ..." names: the words the visitor started it with. */
function labelOf(subject: ReviewSubject): string {
  return subject.origin === 'snippet' ? 'the review of your code' : titleOf(subject);
}

function plantedOf(subject: ReviewSubject): PlantedBugs | null {
  const example = exampleOf(subject);
  return example === null ? null : { count: example.bugCount, bugs: example.bugs };
}

/** How a review in memory ended, beside the way back to it. */
function outcomeOf({ phase, kept }: ReviewModel): string | null {
  switch (phase) {
    case 'running':
      return null;
    case 'done':
    case 'stopped_early':
      return pluralise(kept.length, 'finding');
    case 'cancelled':
      return 'Stopped';
    default:
      return 'Did not finish';
  }
}

function sourceOf(
  subject: ReviewSubject,
  source: Pick<UseDemoSource, 'body' | 'status'>,
  { reviewed, improvedCode }: { reviewed: ReviewedSource | null; improvedCode: string | null },
): WorkspaceSource {
  switch (subject.origin) {
    case 'url':
      return { kind: 'github', target: subject.target, reviewed };
    case 'snippet':
      return { kind: 'snippet', code: subject.code, language: subject.language, improvedCode };
    default:
      if (source.body?.slug === subject.example.slug) return { kind: 'files', files: source.body.files };
      return { kind: source.status === 'error' ? 'files-error' : 'files-loading' };
  }
}

function inputsOf(subject: ReviewSubject): Partial<LaunchInputs> {
  switch (subject.origin) {
    case 'url':
      return { inputMode: 'target', url: subject.url };
    case 'snippet':
      return { inputMode: 'snippet', code: subject.code, language: subject.language };
    default:
      return { inputMode: 'target', exampleSlug: subject.example.slug };
  }
}

/* ---- Title, focus and toasts ---------------------------------------------------------------------------------------------- */

/** The tab says what its address leads to, so a bookmark has the right name. */
function usePageTitle(title: string) {
  useEffect(() => {
    // Without an element, setting it would make a second one beside that of Next.js, which is on its way and says the same.
    if (document.querySelector('title') !== null) document.title = title;
    return () => {
      // Another page may have written its own by now.
      if (document.title === title) document.title = START_TITLE;
    };
  }, [title]);
}

function launchControl(root: HTMLElement | null, origin: ReviewOrigin): HTMLElement | null {
  return root?.querySelector<HTMLElement>(`[data-launch-control="${origin}"]`) ?? null;
}

/** What the hook below remembers of the render before. */
interface ScreenState {
  openId: number | null;
  refusedId: number | null;
  hasReview: boolean;
}

/**
 * Keeps the keyboard where the visitor is looking when the screen changes: on the title of a review that opens, on the
 * first field of the launch screen when they come back to it, and on the control whose request was refused.
 *
 * A refusal can come long after the request, when the visitor has gone on to something else. Focus stays where they put
 * it then: the message is announced anyway, and a key they press must never land on a button that starts a review.
 */
function useFocusHandover(
  rootRef: React.RefObject<HTMLDivElement | null>,
  {
    openId,
    refused,
    hasReview,
  }: {
    openId: number | null;
    refused: { id: number; origin: ReviewOrigin; left: boolean } | null;
    hasReview: boolean;
  },
) {
  const before = useRef<ScreenState>({ openId: null, refusedId: null, hasReview: false });
  const refusedId = refused?.id ?? null;
  const refusedOrigin = refused?.origin ?? null;
  const refusedLate = refused?.left ?? false;

  useEffect(() => {
    const root = rootRef.current;
    const previous = before.current;
    before.current = { openId, refusedId, hasReview };
    if (root === null) return;

    if (openId !== null) {
      if (openId === previous.openId) return;
      root.scrollIntoView({ block: 'start' });
      root.querySelector('h1')?.focus({ preventScroll: true });
      return;
    }
    // What had focus is gone: the workspace, or a button that was removed.
    const adrift = document.activeElement === null || document.activeElement === document.body;
    const closed = previous.openId !== null;
    if (closed) root.scrollIntoView({ block: 'start' });

    if (refusedOrigin !== null && refusedId !== previous.refusedId) {
      if (refusedLate) return;
      const control = launchControl(root, refusedOrigin);
      // Pasted code that failed in the open workspace: whoever reads on with the space bar must not press Review.
      if (closed && refusedOrigin === 'snippet') document.getElementById(SNIPPET_EDITOR_ID)?.focus();
      else if (adrift || askedFrom(control)) control?.focus();
      return;
    }
    if (closed || (previous.hasReview && !hasReview && adrift)) focusLaunch(root);
  }, [rootRef, openId, refusedId, refusedOrigin, refusedLate, hasReview]);
}

/** Whether focus is still on one of the buttons around the control that asked: Review, Run live, Stop. */
function askedFrom(control: HTMLElement | null): boolean {
  const { activeElement } = document;
  const group = control?.closest('form, [data-launch-actions]');
  return activeElement instanceof HTMLButtonElement && group?.contains(activeElement) === true;
}

/** Its first field, or its title on a touch screen, where focus in a field would raise the keyboard over the form. */
function focusLaunch(root: HTMLElement) {
  const field = document.getElementById(SNIPPET_EDITOR_ID) ?? launchControl(root, 'url');
  if (matchesQuery(COARSE_POINTER_QUERY)) root.querySelector('h1')?.focus({ preventScroll: true });
  else field?.focus();
}

/** Says how many free runs are left when only a few are, once per review that used one. The launch screen always does. */
function useFewRunsToast(freeRuns: { remaining: number } | null) {
  const announced = useRef<{ remaining: number } | null>(null);
  useEffect(() => {
    if (freeRuns === null || freeRuns === announced.current) return;
    announced.current = freeRuns;
    const { remaining } = freeRuns;
    if (remaining === 0) void notify('info', 'No free runs left today');
    else if (remaining <= FEW_FREE_RUNS) void notify('info', `${pluralise(remaining, 'free run')} left today`);
  }, [freeRuns]);
}
