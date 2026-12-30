'use client';

import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from 'react';
import { useRouter } from 'next/navigation';
import { ExternalLink } from 'lucide-react';

import { postFailure, wayOn, type PostFailure } from '@/components/account/review/post-failure';
import type { ReviewNotes } from '@/components/account/review/review-notes';
import { returnToReview } from '@/components/account/review/SignInEnded';
import SignInButton from '@/components/account/SignInButton';
import { requestStart } from '@/components/launch/pending-start';
import SeverityMark from '@/components/review/SeverityMark';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { Handled } from '@/components/workspace/handled';
import { sharedLocations } from '@/components/workspace/shared-locations';
import { MAX_POST_FINDINGS } from '@/core/account/limits';
import type { ReviewMode } from '@/core/events';
import { findingHeadline } from '@/core/review/title';
import type { GitHubPrTarget } from '@/core/source/types';
import {
  type FindingTriage,
  postEndpoint,
  type PostPreviewBody,
  postPreviewEndpoint,
  type PostPreviewRequest,
  type PostRequest,
  type PostResultBody,
} from '@/lib/account-protocol';
import { SEVERITY_LABELS } from '@/lib/categories';
import { formatLocation, formatShortLocation, pluralise } from '@/lib/format';
import { HANDLED_LABELS, type FindingView } from '@/lib/review-model';
import { targetLabel, targetUrl } from '@/lib/source-links';
import { cn } from '@/lib/utils';

export interface PostDialogProps {
  shareId: string;
  notes: ReviewNotes;
  /** The findings that were kept, in the order of the list. */
  findings: readonly FindingView[];
  target: GitHubPrTarget;
  mode: ReviewMode;
  onClose: () => void;
  /** Closing does nothing while this is on. The same function every time. */
  onLock: (locked: boolean) => void;
}

/** The sides of the dialog. */
const EDGES = 'px-5 max-md:px-4';

/** From this many on, one press can take all of them or none. */
const MANY = 6;

type Step =
  | { name: 'choose' }
  /** `ids`: the findings whose text this is. */
  | { name: 'check'; preview: PostPreviewBody; ids: readonly string[] }
  | { name: 'posted'; url: string; count: number };

/**
 * Posts findings to the pull request, as the person who is signed in: choose them, see the exact text, and only then send
 * it. The title says which of the three it is and takes the focus each time. When something does not work, the step stays,
 * and the button at the end becomes the way on.
 */
export default function PostDialog(props: PostDialogProps) {
  return (
    <DialogContent
      // The title takes the focus by itself.
      onOpenAutoFocus={(event) => event.preventDefault()}
      className={cn(
        'flex w-[min(44rem,calc(100vw-2rem))] flex-col gap-0 overflow-hidden p-0',
        'max-md:inset-0 max-md:h-dvh max-md:max-h-none max-md:w-full max-md:translate-0 max-md:rounded-none max-md:border-0',
        // In a low window, or with strong zoom, head and foot would leave no room for the text: all of it scrolls.
        'short:block short:overflow-y-auto',
      )}
    >
      <PostSteps {...props} />
    </DialogContent>
  );
}

/** Starts anew each time the dialog opens. */
function PostSteps({ shareId, notes, findings, target, mode, onClose, onLock }: PostDialogProps) {
  const router = useRouter();
  const marks = useSyncExternalStore(notes.subscribe, notes.marks, notes.marks);
  const postedOf = (id: string) => marks.get(id)?.posted ?? null;
  const isPosted = (id: string) => postedOf(id)?.unconfirmed === false;

  const [ticked, setTicked] = useState<ReadonlySet<string>>(
    () => new Set(findings.map(({ finding: { id } }) => id).filter((id) => notes.markOf(id).status === 'open' && postedOf(id) === null)),
  );
  const selected = findings.map(({ finding }) => finding.id).filter((id) => ticked.has(id) && !isPosted(id));
  const tooMany = selected.length > MAX_POST_FINDINGS;

  const [step, setStep] = useState<Step>({ name: 'choose' });
  const [busy, setBusy] = useState<'preview' | 'post' | 'marks' | 'review' | null>(null);
  const [failure, setFailure] = useState<PostFailure | null>(null);

  const title = useRef<HTMLHeadingElement>(null);
  const alert = useRef<HTMLDivElement>(null);
  /** The preview that is being made. It counts for nothing once the person has gone on, or closed the dialog. */
  const request = useRef<AbortController | null>(null);
  const goTo = (next: Step) => {
    request.current?.abort();
    setFailure(null);
    setBusy(null);
    // A new object, so it is a step of its own also when it has the same name.
    setStep({ ...next });
  };
  useEffect(() => title.current?.focus(), [step]);
  // The button that was pressed can be another one now. The reason is right before it.
  useLayoutEffect(() => {
    if (failure !== null && document.activeElement === document.body) alert.current?.focus();
  }, [failure]);

  useEffect(
    () => () => {
      request.current?.abort();
      onLock(false);
    },
    [onLock],
  );

  const preview = async (ids: readonly string[], placement: PostPreviewRequest['placement'] = 'inline') => {
    const { signal } = (request.current = new AbortController());
    setFailure(null);
    setBusy('preview');
    const json: PostPreviewRequest = { findingIds: [...ids], placement };
    const init = { method: 'POST', json, signal } as const;
    const result = await notes.request<PostPreviewBody>(postPreviewEndpoint(shareId), init, 'Nothing was posted.');
    if (signal.aborted) return;
    if (result.ok) {
      goTo({ name: 'check', preview: result.body, ids });
      return;
    }
    if (result.code === 'already_posted') void notes.refresh();
    setBusy(null);
    setFailure(postFailure(result, { target, step: step.name === 'check' ? 'check' : 'choose' }));
  };

  const post = async ({ preview: { previewId, contentHash }, ids }: Extract<Step, { name: 'check' }>) => {
    setFailure(null);
    setBusy('post');
    onLock(true);
    const json: PostRequest = { previewId, contentHash };
    const result = await notes.request<PostResultBody>(postEndpoint(shareId), { method: 'POST', json }, 'Nothing was posted.');
    onLock(false);
    if (result.ok) {
      const { url } = result.body;
      notes.markPosted(ids, { url, unconfirmed: false });
      goTo({ name: 'posted', url, count: ids.length });
      return;
    }
    const failed = postFailure(result, { target, step: 'post' });
    if (failed.code === 'post_unknown') {
      notes.markPosted(ids, { url: null, unconfirmed: true });
      setTicked((current) => new Set([...current].filter((id) => !ids.includes(id))));
    }
    if (failed.code === 'already_posted') void notes.refresh();
    setBusy(null);
    setFailure(failed);
  };

  const chooseAgain = async (fresh: boolean) => {
    if (fresh) {
      setBusy('marks');
      await notes.refresh();
    }
    goTo({ name: 'choose' });
  };

  const reviewAgain = (url: string) => {
    // The dialog goes with the page.
    setBusy('review');
    requestStart({ url, mode }, (href) => router.push(href));
  };

  const where = targetLabel(target);
  if (step.name === 'posted') {
    return (
      <>
        <Said>Posted</Said>
        <Head titleRef={title} title="Posted">
          {step.count === 1 ? '1 finding is' : `${step.count} findings are`} on {where}. To change or delete a comment, open it on
          GitHub.
        </Head>
        <div className={cn('flex flex-wrap items-center gap-2 py-4', EDGES)}>
          <Button asChild>
            <a href={step.url} target="_blank" rel="noopener noreferrer">
              Open the review on GitHub
              <ExternalLink aria-hidden />{' '}
              <span className="sr-only">in a new tab</span>
            </a>
          </Button>
          <Button type="button" variant="outline" onClick={onClose}>
            Done
          </Button>
        </div>
      </>
    );
  }

  const ids = step.name === 'check' ? step.ids : selected;
  const way = failure === null ? null : wayOn(failure, target);
  let next: ReactNode;
  if (way === null) {
    next =
      step.name === 'choose' ? (
        <Button
          key="go"
          type="button"
          loading={busy === 'preview'}
          disabled={selected.length === 0 || tooMany}
          onClick={() => void preview(selected)}
        >
          {busy === 'preview' ? 'Preparing' : 'Preview'}
        </Button>
      ) : (
        <Button key="go" type="button" loading={busy !== null} onClick={() => void post(step)}>
          {busy === 'post' ? 'Posting' : busy === 'preview' ? 'Preparing' : `Post ${pluralise(step.ids.length, 'finding')}`}
        </Button>
      );
  } else {
    switch (way.kind) {
      case 'preview':
        next = (
          <Button key="go" type="button" onClick={() => void preview(ids, way.placement)}>
            {way.label}
          </Button>
        );
        break;
      case 'choose':
        next = (
          <Button key="choose" type="button" loading={busy === 'marks'} onClick={() => void chooseAgain(way.fresh)}>
            {busy === 'marks' ? 'Loading' : way.label}
          </Button>
        );
        break;
      case 'review':
        // Another element than the button that was pressed, so a second press of Enter cannot start a review.
        next = (
          <Button key="review" type="button" loading={busy === 'review'} onClick={() => reviewAgain(way.url)}>
            {busy === 'review' ? 'Starting' : 'Review it again'}
          </Button>
        );
        break;
      case 'link':
        next = (
          <Button key="link" asChild>
            <a href={way.href} target="_blank" rel="noopener noreferrer">
              {way.label}
              <ExternalLink aria-hidden />{' '}
              <span className="sr-only">on GitHub, in a new tab</span>
            </a>
          </Button>
        );
        break;
      case 'sign-in':
        next = (
          <SignInButton key="sign-in" returnTo={returnToReview(shareId)}>
            Sign in again
          </SignInButton>
        );
        break;
      case 'close':
        next = (
          <Button key="close" type="button" variant="outline" onClick={onClose}>
            Close
          </Button>
        );
    }
  }

  let count: string | null = null;
  if (way?.kind === 'sign-in') count = 'You come back to this review.';
  else if (step.name === 'choose') count = tooMany ? `${selected.length} selected, ${MAX_POST_FINDINGS} at most` : `${selected.length} selected`;

  return (
    <>
      <Said>{busy === 'post' && step.name === 'check' ? `Posting ${pluralise(step.ids.length, 'finding')}` : ''}</Said>
      {step.name === 'choose' ? (
        <Head titleRef={title} title="Choose findings to post">
          They go to {where} as one review from you. You see the exact text first.
        </Head>
      ) : (
        <Head titleRef={title} title="Check what will be posted">
          Goes to {step.preview.pullRequest} as @{step.preview.login}. GitHub shows this text as formatted comments. Bots on
          this repository can react to it.
        </Head>
      )}
      {/* Each step starts at its top. */}
      <div key={step.name} className="scrollbar-thin min-h-0 flex-1 overflow-y-auto max-md:grow short:overflow-visible">
        {step.name === 'choose' ? (
          <Choice
            findings={findings}
            markOf={(id) => marks.get(id) ?? null}
            pullRequestUrl={targetUrl(target)}
            selected={selected}
            onChange={(next) => {
              setFailure(null);
              setTicked(next);
            }}
          />
        ) : (
          <Preview preview={step.preview} />
        )}
      </div>
      <div className={cn('border-t border-border py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]', EDGES)}>
        {failure !== null && (
          <div ref={alert} role="alert" tabIndex={-1} className="mb-2.5 space-y-1 rounded-sm text-sm">
            <p className="text-destructive">{failure.message}</p>
            {failure.note !== null && <p>{failure.note}</p>}
          </div>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <p role="status" className="mr-auto text-sm text-muted-foreground">
            {count}
          </p>
          {step.name === 'check' && (
            <Button type="button" variant="outline" disabled={busy === 'post'} onClick={() => goTo({ name: 'choose' })}>
              Back
            </Button>
          )}
          {way?.kind === 'link' && way.retry && (
            <Button type="button" variant="outline" onClick={() => void preview(ids)}>
              Try again
            </Button>
          )}
          {next}
        </div>
      </div>
    </>
  );
}

function Head({
  titleRef,
  title,
  children,
}: {
  titleRef: RefObject<HTMLHeadingElement | null>;
  title: string;
  children: ReactNode;
}) {
  return (
    <DialogHeader className="border-b border-border px-5 pt-4 pr-13 pb-3.5 max-md:pl-4">
      <DialogTitle ref={titleRef} tabIndex={-1} className="w-fit rounded-sm">
        {title}
      </DialogTitle>
      <DialogDescription className="[overflow-wrap:anywhere]">{children}</DialogDescription>
    </DialogHeader>
  );
}

/**
 * Spoken only. The live region of the page is out of reach while a dialog is open. It stands first in every step, so it
 * is one element that changes its text.
 */
function Said({ children }: { children: string }) {
  return (
    <p role="status" className="sr-only">
      {children}
    </p>
  );
}

function Choice({
  findings,
  markOf,
  pullRequestUrl,
  selected,
  onChange,
}: {
  findings: readonly FindingView[];
  markOf: (id: string) => FindingTriage | null;
  pullRequestUrl: string;
  selected: readonly string[];
  onChange: (ticked: ReadonlySet<string>) => void;
}) {
  const locations = useMemo(() => sharedLocations(findings), [findings]);
  const open = findings.map(({ finding }) => finding.id).filter((id) => markOf(id)?.posted?.unconfirmed !== false);
  const all = selected.length === open.length;
  return (
    <>
      {findings.length >= MANY && open.length > 0 && (
        <p className={cn('border-b border-border py-2 text-sm', EDGES)}>
          <Button type="button" variant="link" size="sm" onClick={() => onChange(new Set(all ? [] : open))}>
            {all ? 'Select none' : 'Select all'}
          </Button>
        </p>
      )}
      <ul role="list" aria-label="Findings to post">
        {findings.map(({ finding }) => {
          const mark = markOf(finding.id);
          return (
            <ChoiceRow
              key={finding.id}
              finding={finding}
              location={
                finding.file === null
                  ? null
                  : (locations.get(finding.id) ?? formatShortLocation(finding.file, finding.line))
              }
              handled={mark === null || mark.status === 'open' ? null : mark.status}
              posted={mark?.posted ?? null}
              pullRequestUrl={pullRequestUrl}
              checked={selected.includes(finding.id)}
              onCheckedChange={(checked) => {
                const next = new Set(selected);
                if (checked) next.add(finding.id);
                else next.delete(finding.id);
                onChange(next);
              }}
            />
          );
        })}
      </ul>
    </>
  );
}

function ChoiceRow({
  finding,
  location,
  handled,
  posted,
  pullRequestUrl,
  checked,
  onCheckedChange,
}: {
  finding: FindingView['finding'];
  /** Null: it names no file. */
  location: string | null;
  handled: Handled | null;
  posted: FindingTriage['posted'];
  pullRequestUrl: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  const factsId = useId();
  const isPosted = posted !== null && !posted.unconfirmed;
  return (
    <li
      className={cn(
        'relative grid grid-cols-[16px_12px_minmax(0,1fr)] items-start gap-x-3 border-b border-border py-2.5 last:border-b-0 max-md:py-3',
        EDGES,
        !isPosted && 'transition-colors duration-(--dur-1) ease-out hover:bg-surface-hover',
      )}
    >
      {/* The label covers the whole row; only a link lies above it. */}
      <label className="contents">
        <Checkbox
          checked={checked}
          disabled={isPosted}
          aria-describedby={factsId}
          className="mt-0.5"
          onChange={(event) => onCheckedChange(event.target.checked)}
        />
        <SeverityMark severity={finding.severity} className="mt-1" />
        <span className="text-base leading-5 [overflow-wrap:anywhere]">
          <span className="sr-only">{SEVERITY_LABELS[finding.severity] ?? finding.severity}:</span>{' '}
          {findingHeadline(finding)}
          <span aria-hidden className={cn('absolute inset-0', !isPosted && 'cursor-pointer')} />
        </span>
      </label>
      <p id={factsId} className="col-start-3 mt-[3px] flex flex-wrap gap-x-3 text-xs text-muted-foreground">
        {location === null ? (
          <span>Whole review</span>
        ) : (
          <code className="min-w-0 font-mono [overflow-wrap:anywhere]">{location}</code>
        )}{' '}
        {handled !== null && <span>{HANDLED_LABELS[handled]}</span>} {posted?.unconfirmed && <span>Not confirmed by GitHub</span>}
        {isPosted && (
          <a
            href={posted.url ?? pullRequestUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="touch-target relative inline-flex items-center gap-1 rounded-sm text-foreground underline decoration-border-strong underline-offset-3 hover:decoration-current"
          >
            Already posted <span className="sr-only">(opens on GitHub)</span>
            <ExternalLink aria-hidden className="size-3" />
          </a>
        )}
      </p>
    </li>
  );
}

/** The text as it will be sent, whole and as plain text. */
function Preview({ preview: { body, comments } }: { preview: PostPreviewBody }) {
  return (
    <div className={cn('space-y-4 py-4', EDGES)}>
      <PreviewPart title="Review comment" text={body} />
      {comments.map(({ path, line, startLine, body: text }, index) => (
        <PreviewPart key={index} code title={formatLocation(path, startLine ?? line, line)} text={text} />
      ))}
    </div>
  );
}

function PreviewPart({ title, code = false, text }: { title: string; code?: boolean; text: string }) {
  return (
    <section>
      <h3 className={cn('mb-1.5 [overflow-wrap:anywhere]', code ? 'font-mono text-code font-medium' : 'text-sm font-semibold')}>
        {title}
      </h3>
      <pre
        tabIndex={0}
        role="group"
        aria-label={code ? `Comment on ${title}` : title}
        className="rounded-md border border-border bg-surface-code px-3 py-2.5 font-mono text-code [overflow-wrap:anywhere] whitespace-pre-wrap text-code-foreground"
      >
        {text}
      </pre>
    </section>
  );
}
