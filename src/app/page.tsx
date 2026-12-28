'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import { creditsTone, useCredits } from '@/components/CreditsNotice';
import LaunchScreen, { type LaunchInputs } from '@/components/launch/LaunchScreen';
import { SNIPPET_EDITOR_ID } from '@/components/launch/SnippetEditor';
import { DEFAULT_EXAMPLE_SLUG, exampleName, useDemoExamples } from '@/components/launch/use-demo-examples';
import {
  useReviewSession,
  type ReviewOrigin,
  type ReviewSubject,
  type ShownReview,
} from '@/components/launch/use-review-session';
import { visitorFailure } from '@/components/launch/visitor-errors';
import { useDemoSource, type UseDemoSource } from '@/components/source/use-demo-source';
import ReviewWorkspace, { type WorkspaceSource } from '@/components/workspace/ReviewWorkspace';
import type { DemoExampleSummary } from '@/core/demo/schema';
import { formatTargetLabel } from '@/core/github/url';
import type { ReviewTarget } from '@/core/source/types';
import { pluralise } from '@/lib/format';
import type { ReviewModel } from '@/lib/review-model';

const INITIAL_INPUTS: LaunchInputs = {
  inputMode: 'target',
  url: '',
  code: '',
  language: 'javascript',
  exampleSlug: DEFAULT_EXAMPLE_SLUG,
  reviewMode: 'single-agent',
  byok: null,
};

/** From this many free runs left, a review says so when it starts to use one. */
const FEW_FREE_RUNS = 2;

/**
 * Home: the launch screen (a GitHub URL, a bundled example or pasted code), which the review workspace replaces in
 * place once a review has something to show. "New review" comes back here with every input kept, and the last review
 * stays in memory behind "Back to ...".
 *
 * The visitor's own API key (BYOK) lives only in this page's state: it is passed to each live run or snippet review and
 * never written to storage, the URL or the DOM. The free runs left are read again after every request that may have
 * used one. The multi-agent switch is page state too: off on every load, and sent only with live agent runs.
 */
export default function Home() {
  const [inputs, setInputs] = useState<LaunchInputs>(INITIAL_INPUTS);
  const updateInputs = (change: Partial<LaunchInputs>) => setInputs((current) => ({ ...current, ...change }));
  const { byok, reviewMode, exampleSlug } = inputs;

  const review = useReviewSession();
  const { run, shown, open, refusal, starting, busy } = review;
  const examples = useDemoExamples();
  const { credits: status, refresh: refreshCredits } = useCredits();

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
  useFewRunsToast(review.freeRuns);

  const rootRef = useRef<HTMLDivElement>(null);
  useFocusHandover(rootRef, {
    openId: open ? (shown?.session.id ?? null) : null,
    refused: refusal === null ? null : { id: refusal.session.id, origin: refusal.session.subject.origin },
    hasReview: shown !== null,
  });

  /** `byok` is read here and not kept with the review, so a forgotten key is never used again. */
  const begin = (subject: ReviewSubject, fromWorkspace = false) => review.start(subject, byok, { fromWorkspace });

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

  return (
    <div ref={rootRef}>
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
          inputs={inputs}
          onInputsChange={updateInputs}
          examples={examples}
          example={selected}
          source={source}
          credits={credits}
          creditsExhausted={creditsExhausted}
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
  const { session, shareId, improvedCode } = shown;
  const { subject, startedAt } = session;
  const { failure, phase } = shown.model;
  const { body, status } = source;
  const model = useMemo(
    () => (failure === null ? shown.model : { ...shown.model, failure: visitorFailure(failure) }),
    [shown.model, failure],
  );
  const workspaceSource = useMemo(
    () => sourceOf(subject, { body, status }, improvedCode),
    [subject, body, status, improvedCode],
  );
  const replaying = subject.origin === 'replay';
  const unfinished = phase === 'interrupted' || phase === 'cancelled' || (phase === 'failed' && failure?.retryable);

  return (
    <ReviewWorkspace
      model={model}
      title={titleOf(subject, source)}
      target={targetOf(subject)}
      source={workspaceSource}
      playback={replaying ? 'replay' : 'live'}
      startedAt={startedAt}
      shareId={shareId}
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

/** The heading of the workspace: the pull request's own title where it is known. */
function titleOf(subject: ReviewSubject, source: UseDemoSource): string {
  if (subject.origin === 'url') return formatTargetLabel(subject.target);
  if (subject.origin === 'snippet') return 'Your code';
  const { example } = subject;
  return source.body?.slug === example.slug ? source.body.pr.title : exampleName(example);
}

/** What "Back to ..." names: the words the visitor started it with. */
function labelOf(subject: ReviewSubject): string {
  if (subject.origin === 'url') return formatTargetLabel(subject.target);
  return subject.origin === 'snippet' ? 'the review of your code' : exampleName(subject.example);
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
  improvedCode: string | null,
): WorkspaceSource {
  switch (subject.origin) {
    case 'url':
      return { kind: 'github', target: subject.target };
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

/* ---- Focus and toasts ---------------------------------------------------------------------------------------------- */

function launchControl(root: HTMLElement | null, origin: ReviewOrigin): HTMLElement | null {
  return root?.querySelector<HTMLElement>(`[data-launch-control="${origin}"]`) ?? null;
}

/**
 * Keeps the keyboard where the visitor is looking when the screen changes: on the title of a review that opens, on the
 * first field of the launch screen when they come back to it, and on the control whose request was refused.
 */
function useFocusHandover(
  rootRef: React.RefObject<HTMLDivElement | null>,
  {
    openId,
    refused,
    hasReview,
  }: { openId: number | null; refused: { id: number; origin: ReviewOrigin } | null; hasReview: boolean },
) {
  const before = useRef<{ openId: number | null; refusedId: number | null; hasReview: boolean }>({
    openId: null,
    refusedId: null,
    hasReview: false,
  });
  const refusedId = refused?.id ?? null;
  const refusedOrigin = refused?.origin ?? null;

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
    if (previous.openId !== null) root.scrollIntoView({ block: 'start' });
    if (refusedOrigin !== null && refusedId !== previous.refusedId) {
      launchControl(root, refusedOrigin)?.focus();
    } else if (previous.openId !== null || (previous.hasReview && !hasReview && document.activeElement === document.body)) {
      (document.getElementById(SNIPPET_EDITOR_ID) ?? launchControl(root, 'url'))?.focus();
    }
  }, [rootRef, openId, refusedId, refusedOrigin, hasReview]);
}

/** Says how many free runs are left when only a few are, once per review that used one. The launch screen always does. */
function useFewRunsToast(freeRuns: { remaining: number } | null) {
  const announced = useRef<{ remaining: number } | null>(null);
  useEffect(() => {
    if (freeRuns === null || freeRuns === announced.current) return;
    announced.current = freeRuns;
    const { remaining } = freeRuns;
    if (remaining === 0) toast.info('No free runs left today');
    else if (remaining <= FEW_FREE_RUNS) toast.info(`${pluralise(remaining, 'free run')} left today`);
  }, [freeRuns]);
}
