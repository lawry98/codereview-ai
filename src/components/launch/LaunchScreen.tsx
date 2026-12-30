'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

import type { CreditsSummary } from '@/components/CreditsNotice';
import BackToReview, { type BackToReviewProps } from '@/components/launch/BackToReview';
import type { LiveCost } from '@/components/launch/ExampleActions';
import ExampleList from '@/components/launch/ExampleList';
import ExamplePane, { ExampleDetails, type ExampleViewProps } from '@/components/launch/ExamplePane';
import ReviewForm, { type StartState } from '@/components/launch/ReviewForm';
import RunOptions from '@/components/launch/RunOptions';
import SnippetEditor, { SNIPPET_EDITOR_ID } from '@/components/launch/SnippetEditor';
import SnippetForm, { SNIPPET_ERROR_ID } from '@/components/launch/SnippetForm';
import type { UseDemoExamples } from '@/components/launch/use-demo-examples';
import type { Refusal, ReviewOrigin, ReviewSession } from '@/components/launch/use-review-session';
import FooterNote from '@/components/shell/FooterNote';
import type { UseDemoSource } from '@/components/source/use-demo-source';
import { Skeleton } from '@/components/ui/skeleton';
import { tabClasses } from '@/components/ui/tab-classes';
import Splitter from '@/components/workspace/Splitter';
import { useSheetWidth } from '@/components/workspace/use-sheet-width';
import type { Byok } from '@/core/byok';
import type { DemoExampleSummary } from '@/core/demo/schema';
import { formatTargetLabel } from '@/core/github/url';
import type { ReviewMode } from '@/core/events';
import type { ReviewTarget } from '@/core/source/types';
import { COARSE_POINTER_QUERY, DESKTOP_QUERY, matchesQuery, PHONE_QUERY, useMediaQuery } from '@/hooks/use-media-query';
import { cn } from '@/lib/utils';
import type { SupportedLanguage } from '@/types';

export type InputMode = 'target' | 'snippet';

const INPUT_MODES: readonly { value: InputMode; label: string }[] = [
  { value: 'target', label: 'Pull request or repo' },
  { value: 'snippet', label: 'Paste code' },
];

/** What the visitor has put in. The page keeps it, so it is all still there after a review. */
export interface LaunchInputs {
  inputMode: InputMode;
  url: string;
  code: string;
  language: SupportedLanguage;
  /** The example in view; null when its row was closed on a phone. */
  exampleSlug: string | null;
  reviewMode: ReviewMode;
  /** The visitor's own key: page state only. */
  byok: Byok | null;
}

export interface LaunchScreenProps {
  inputs: LaunchInputs;
  /** Below the address, instead of addresses to try. */
  urlHint: ReactNode;
  onInputsChange: (change: Partial<LaunchInputs>) => void;
  examples: UseDemoExamples;
  /** The example in view, and its files. */
  example: DemoExampleSummary | null;
  source: UseDemoSource;
  credits: CreditsSummary | null;
  /** No free runs are left, by the count or by the latest refusal. */
  creditsExhausted: boolean;
  /** A new object opens the form for the visitor's own key: a review was asked for that needs one. */
  keyRequest: object | null;
  /** The review that is starting from here. */
  starting: ReviewSession | null;
  refusal: Refusal | null;
  /** A live review is starting or running, so no other can start. */
  busy: boolean;
  /** The review in memory, if any. */
  back: BackToReviewProps | null;
  onReviewTarget: (url: string, target: ReviewTarget) => void;
  onReviewCode: () => void;
  onReplayExample: (example: DemoExampleSummary) => void;
  onRunExample: (example: DemoExampleSummary) => void;
  onStop: () => void;
}

/** What comes back, for whoever has never seen a review of this app. It holds for a pull request and for pasted code. */
export const WHAT_YOU_GET =
  'You get each finding on its exact lines, with a suggested fix. For a pull request, the AI also reads the files around the change.';

/** Beside every control that waits for a running review. One that is only starting says so itself, for a moment. */
export const BLOCKED_REASON = 'A review is running. Stop it to start another.';

/**
 * The screen a review starts from: what to review and how in the sheet, and in the pane what will be reviewed (the
 * selected example's diff, or the paste editor). It stays until the review has something to show; a refusal appears at
 * the control that asked.
 */
export default function LaunchScreen({
  inputs,
  urlHint,
  onInputsChange,
  examples,
  example,
  source,
  credits,
  creditsExhausted,
  keyRequest,
  starting,
  refusal,
  busy,
  back,
  onReviewTarget,
  onReviewCode,
  onReplayExample,
  onRunExample,
  onStop,
}: LaunchScreenProps) {
  const { inputMode, url, code, language, reviewMode, byok } = inputs;
  const sheetWidth = useSheetWidth();
  const phone = useMediaQuery(PHONE_QUERY);
  const twoColumns = useMediaQuery(DESKTOP_QUERY, true);
  // Review was pressed with an empty editor; anything typed since answers it.
  const [emptySubmit, setEmptySubmit] = useState(false);

  const id = useId();
  const sheetId = `${id}-sheet`;
  const titleId = `${id}-title`;
  const examplesId = `${id}-examples`;
  const modeNoteId = `${id}-mode-note`;
  const blockedId = `${id}-blocked`;

  const snippetMode = inputMode === 'snippet';
  const startingOrigin = starting?.subject.origin ?? null;
  const startingTarget = starting?.subject.origin === 'url' ? formatTargetLabel(starting.subject.target) : null;
  const multiAgent = reviewMode === 'multi-agent';

  const stateOf = (origin: ReviewOrigin): StartState =>
    startingOrigin === origin ? 'starting' : startingOrigin !== null || busy ? 'blocked' : 'ready';
  const blockedReason = busy && starting === null ? BLOCKED_REASON : null;

  // "No free runs" is answered once a key is set, and a refused URL once another one is typed.
  const refused = refusal !== null && !(refusal.credits && byok !== null) ? refusal : null;
  const refusedSubject = refused?.session.subject;

  const formState = stateOf(snippetMode ? 'snippet' : 'url');
  const describedBy = blockedReason !== null ? blockedId : !snippetMode && multiAgent ? modeNoteId : undefined;

  const cost: LiveCost = { credits, exhausted: creditsExhausted, byokActive: byok !== null, multiAgent };
  const exampleView = (shown: DemoExampleSummary): ExampleViewProps => {
    const own = startingOrigin === 'replay' || startingOrigin === 'live' ? startingOrigin : null;
    const mine = slugOf(starting) === shown.slug ? own : null;
    return {
      example: shown,
      source,
      actions: {
        cost,
        starting: mine,
        blocked: mine === null && (busy || starting !== null),
        blockedReason,
        refusal: refused !== null && slugOf(refused.session) === shown.slug ? refused.message : null,
        onReplay: () => onReplayExample(shown),
        onRunLive: () => onRunExample(shown),
        onStop,
      },
    };
  };

  const updateCode = (next: string) => {
    setEmptySubmit(false);
    onInputsChange({ code: next });
  };
  /** From Review and from the editor: Ctrl+Enter there. */
  const submitCode = () => {
    if (stateOf('snippet') !== 'ready') return;
    if (code.trim() === '') {
      setEmptySubmit(true);
      document.getElementById(SNIPPET_EDITOR_ID)?.focus();
      return;
    }
    onReviewCode();
  };
  const snippetRefusal = refusedSubject?.origin === 'snippet' ? (refused?.message ?? null) : null;
  const snippetError = emptySubmit || snippetRefusal !== null ? SNIPPET_ERROR_ID : undefined;

  /** One press of "Paste code" and the visitor can paste. Not on touch, where that would bring up the keyboard. */
  const focusEditor = useRef(false);
  useEffect(() => {
    if (!focusEditor.current) return;
    focusEditor.current = false;
    if (snippetMode) document.getElementById(SNIPPET_EDITOR_ID)?.focus({ preventScroll: true });
  }, [snippetMode]);
  const chooseMode = (mode: InputMode) => {
    focusEditor.current = mode === 'snippet' && !snippetMode && !matchesQuery(COARSE_POINTER_QUERY);
    onInputsChange({ inputMode: mode });
  };

  return (
    <div className="lg:grid lg:grid-cols-[var(--sheet-w)_0_minmax(0,1fr)] lg:items-start" style={sheetWidth.style}>
      <section
        id={sheetId}
        aria-labelledby={titleId}
        className="flex flex-col lg:sheet-scroll lg:stays-in-view lg:sticky lg:top-(--header-h) lg:h-[calc(100dvh-var(--header-h))] lg:shadow-[inset_-1px_0_0_var(--border)]"
      >
        {back && <BackToReview {...back} />}
        <h1
          id={titleId}
          tabIndex={-1}
          className="px-5 pt-[22px] text-xl font-semibold tracking-[-0.01em] outline-none max-md:px-4"
        >
          Start a review
        </h1>
        <p className="mt-1 px-5 text-base text-foreground-soft max-md:px-4">{WHAT_YOU_GET}</p>
        {/* Always mounted, so what happens between the press and the first event is announced. */}
        <p role="status" className="sr-only">
          {starting !== null && `Starting the review${startingTarget === null ? '' : ` of ${startingTarget}`}`}
        </p>
        <div
          role="group"
          aria-label="Review input"
          className="mt-3.5 flex min-h-[34px] shrink-0 flex-wrap gap-x-4 border-b border-border px-5 max-md:min-h-11 max-md:px-4 lg:mr-px"
        >
          {INPUT_MODES.map(({ value, label }) => (
            <button
              key={value}
              type="button"
              aria-pressed={inputMode === value}
              data-label={label}
              onClick={() => chooseMode(value)}
              // No padding at its sides, so the focus ring stands outside the words.
              className={cn(tabClasses, '-mb-px h-auto items-start px-0 outline-offset-2')}
            >
              {label}
            </button>
          ))}
        </div>

        <div className={cn('px-5 pt-4 max-md:px-4', snippetMode && 'pb-5')}>
          {snippetMode ? (
            <SnippetForm
              code={code}
              onCodeChange={updateCode}
              language={language}
              onLanguageChange={(next) => onInputsChange({ language: next })}
              onSubmit={submitCode}
              onStop={onStop}
              state={formState}
              refusal={snippetRefusal}
              describedBy={describedBy}
              empty={emptySubmit}
              inlineEditor={!twoColumns}
            />
          ) : (
            <ReviewForm
              value={url}
              onChange={(next) => onInputsChange({ url: next })}
              onSubmit={onReviewTarget}
              onStop={onStop}
              state={formState}
              starting={startingTarget}
              hint={urlHint}
              refusal={
                refusedSubject?.origin === 'url' && refusedSubject.url === url.trim() ? (refused?.message ?? null) : null
              }
              describedBy={describedBy}
            />
          )}
          {blockedReason !== null && (
            <p id={blockedId} className="mt-2 text-sm">
              {blockedReason}
            </p>
          )}
          <RunOptions
            multiAgent={
              snippetMode
                ? null
                : {
                    checked: multiAgent,
                    onChange: (checked) => onInputsChange({ reviewMode: checked ? 'multi-agent' : 'single-agent' }),
                    noteId: modeNoteId,
                  }
            }
            credits={credits}
            exhausted={creditsExhausted}
            byok={byok}
            keyRequest={keyRequest}
            onByokChange={(next) => onInputsChange({ byok: next })}
            className="mt-4"
          />
        </div>

        {!snippetMode && (
          <section aria-labelledby={examplesId}>
            <h2 id={examplesId} className="px-5 pt-[22px] pb-2 text-sm font-semibold max-md:px-4">
              Example pull requests with planted bugs
            </h2>
            <ExampleList
              {...examples}
              selectedSlug={example?.slug ?? null}
              // Only a phone can close the open row again: elsewhere one example always fills the pane.
              onSelect={(slug) => onInputsChange({ exampleSlug: phone && slug === example?.slug ? null : slug })}
              renderDetails={
                phone ? (shown) => <ExampleDetails key={shown.slug} {...exampleView(shown)} /> : undefined
              }
            />
          </section>
        )}

        <FooterNote className="mt-auto px-5 pt-4 pb-3.5 max-lg:hidden" />
      </section>

      <Splitter controls={sheetId} label="Resize the start panel" />

      {snippetMode
        ? twoColumns && (
            <SnippetEditor
              layout="pane"
              value={code}
              onChange={updateCode}
              language={language}
              invalid={emptySubmit}
              describedBy={snippetError}
              onSubmit={submitCode}
            />
          )
        : !phone && (
            <div className="min-w-0 bg-surface-code max-lg:border-t max-lg:border-border max-md:hidden lg:min-h-[calc(100dvh-var(--header-h))]">
              {example ? <ExamplePane key={example.slug} {...exampleView(example)} /> : <NoExample {...examples} />}
            </div>
          )}
      {/* In one column the page ends here, below the code. */}
      <FooterNote className="-mt-px border-t border-border px-5 pt-3 pb-3.5 max-md:px-4 lg:hidden" />
    </div>
  );
}

/** The pane without an example: the shape of one while the list loads, or what the pane is for. */
function NoExample({ loading }: { loading: boolean }) {
  if (loading) {
    return (
      <div aria-hidden className="space-y-3 pt-[26px] pr-(--pane-end) pb-6 pl-(--pane-text)">
        <Skeleton className="h-4 w-56" />
        <Skeleton className="h-3 w-full max-w-112" />
        <Skeleton className="h-3 w-64" />
      </div>
    );
  }
  return (
    <p className="pt-[22px] pr-(--pane-end) pb-6 pl-(--pane-text) text-base text-muted-foreground">
      Enter a pull request or repository URL, or paste code. The review opens here.
    </p>
  );
}

function slugOf(session: ReviewSession | null): string | null {
  const subject = session?.subject;
  return subject?.origin === 'replay' || subject?.origin === 'live' ? subject.example.slug : null;
}
