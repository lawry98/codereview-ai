'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { flushSync } from 'react-dom';

import { isBackFromSignIn, removeReturnMark } from '@/components/account/review/after-sign-in';
import type { AccountReviewProps } from '@/components/account/review/AccountReviewLoader';
import NotYours from '@/components/account/review/NotYours';
import PostBar from '@/components/account/review/PostBar';
import { createReviewNotes, type ReviewNotes, type SignedOut } from '@/components/account/review/review-notes';
import SignInEnded from '@/components/account/review/SignInEnded';
import YourNotes from '@/components/account/review/YourNotes';
import { requestStart } from '@/components/launch/pending-start';
import type { ReviewOwnership, WorkspaceAccount } from '@/components/workspace/workspace-account';
import { accountRequest } from '@/lib/account-client';
import { findingHeadline } from '@/core/review/title';
import { accountRunEndpoint, type AccountRunBody, REVIEWS_PATH } from '@/lib/account-protocol';
import { notify } from '@/lib/notify';
import { HANDLED_LABELS } from '@/lib/review-model';
import { getClientSession, useClientSession } from '@/lib/session-client';
import { targetUrl } from '@/lib/source-links';

/**
 * What an account adds to a review, for as long as the sign-in lasts: everything private leaves the page together with it.
 * The header asks who is signed in, so this only waits for the answer.
 */
export default function AccountReview(props: AccountReviewProps) {
  const session = useClientSession();
  const login = session.state === 'signed_in' ? session.viewer.login : null;
  /** In memory only, and gone with the dialog that shows it, with the page, and with the next sign-in. */
  const [signedOut, setSignedOut] = useState<SignedOut | null>(null);
  if (login !== null && signedOut !== null) setSignedOut(null);
  // "Sign in again" leaves with the dialog open, and the browser can keep the page for Back as it is at that moment.
  useEffect(() => {
    if (signedOut === null) return;
    const forget = () => flushSync(() => setSignedOut(null));
    window.addEventListener('pagehide', forget);
    return () => window.removeEventListener('pagehide', forget);
  }, [signedOut]);
  const onSignedOut = useCallback((what: SignedOut) => {
    const now = getClientSession();
    // Signing out was the person's own wish, and the page is about to go.
    if (now.state === 'signed_out' && !now.leaving) setSignedOut(what);
  }, []);

  // A page that opens with a replay has no notes to show yet. Once they are there, a replay only puts them away.
  const [asked, setAsked] = useState(!props.running);
  if (!props.running && !asked) setAsked(true);

  const [isBack] = useState(isBackFromSignIn);
  useEffect(removeReturnMark, []);

  if (login !== null) return asked && <SignedIn key={login} {...props} isBack={isBack} onSignedOut={onSignedOut} />;
  return (
    signedOut !== null && <SignInEnded shareId={props.shareId} {...signedOut} onClose={() => setSignedOut(null)} />
  );
}

interface Props extends AccountReviewProps {
  /** The page was opened by coming back from a sign-in that began on it. */
  isBack: boolean;
  /** A request was refused because the sign-in has ended. The same function every time. */
  onSignedOut: (what: SignedOut) => void;
}

/** How long to wait before the owner's notes are asked for once more, when there was no usable answer. */
const RETRY_AFTER_MS = [2_000, 10_000];

const IN_YOUR_REVIEWS = (
  <>
    In{' '}
    <Link
      href={REVIEWS_PATH}
      prefetch={false}
      className="rounded-sm underline decoration-border-strong underline-offset-3 hover:decoration-current"
    >
      your reviews
    </Link>
  </>
);

/**
 * Asks the server whose review it is. For one that is not the person's own there are no notes, whoever has some: the
 * run details only say what it takes to have them.
 */
function SignedIn(props: Props) {
  const { shareId, target, mode, inHistory, isBack, onOwnership, onSignedOut } = props;
  const router = useRouter();
  /** Null until there is an answer. */
  const [answer, setAnswer] = useState<{ notes: ReviewNotes; canPost: boolean } | 'not_own' | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let notes: ReviewNotes | null = null;
    void loadRun(shareId, controller.signal).then((body) => {
      if (body === null || controller.signal.aborted) return;
      if (!body.owned) {
        setAnswer('not_own');
        return;
      }
      notes = createReviewNotes({ runId: shareId, triage: body.triage, onSignedOut });
      setAnswer({ notes, canPost: body.posting === 'possible' });
    });
    return () => {
      controller.abort();
      notes?.end();
    };
  }, [shareId, onSignedOut]);

  const isOwn = answer === null ? inHistory === true : answer !== 'not_own';
  const isStrange = answer === 'not_own';
  const ownership = useMemo<ReviewOwnership | null>(() => {
    if (!isStrange && !isOwn && inHistory === undefined) return null;
    const url = target === null || target.kind === 'demo' ? null : targetUrl(target);
    const onRunAgain = url === null ? null : () => requestStart({ url, mode }, (href) => router.push(href));
    const isDeleted = isStrange && inHistory === true;
    return {
      isOwn,
      text: isOwn ? IN_YOUR_REVIEWS : isDeleted ? 'No longer in your reviews.' : inHistory === false ? NOT_ADDED : NOT_YOURS,
      notice: isStrange && inHistory === undefined && isBack ? <NotYours onRunAgain={onRunAgain} /> : null,
      isDeleted,
      onRunAgain,
    };
  }, [isOwn, isStrange, inHistory, isBack, target, mode, router]);
  // Before the page is painted, like the notes.
  useLayoutEffect(() => onOwnership(ownership), [ownership, onOwnership]);
  useLayoutEffect(() => () => onOwnership(null), [onOwnership]);

  return answer !== null && answer !== 'not_own' && <OwnReview {...props} {...answer} />;
}

const NOT_ADDED = 'Could not be added to your reviews.';
const NOT_YOURS = 'Not in your reviews. Only a review started while signed in can have notes or be posted.';

async function loadRun(shareId: string, signal: AbortSignal): Promise<AccountRunBody | null> {
  for (let attempt = 0; ; attempt += 1) {
    const result = await accountRequest<AccountRunBody>(accountRunEndpoint(shareId), { signal });
    if (result.ok) return result.body;
    const worthTrying = result.code === 'network' || result.code === 'unavailable';
    if (signal.aborted || !worthTrying || attempt >= RETRY_AFTER_MS.length) return null;
    await new Promise((resolve) => setTimeout(resolve, RETRY_AFTER_MS[attempt]));
    if (signal.aborted) return null;
  }
}

/** Hands what the owner sees to the workspace. It draws nothing itself. */
function OwnReview({
  notes,
  canPost,
  shareId,
  running,
  target,
  findings,
  mode,
  onChange,
  onSay,
}: Props & { notes: ReviewNotes; canPost: boolean }) {
  const marks = useSyncExternalStore(notes.subscribe, notes.marks, notes.marks);

  const account = useMemo<WorkspaceAccount | null>(() => {
    if (running) return null;
    const kept = new Set(findings.map(({ finding }) => finding.id));
    const statusOf = (id: string) => marks.get(id)?.status ?? 'open';
    return {
      statusOf,
      hasComments: (id) => (marks.get(id)?.comments.length ?? 0) > 0,
      renderActions: (id) =>
        kept.has(id) ? <YourNotes key={id} notes={notes} findingId={id} target={target} onSay={onSay} /> : null,
      sheet:
        canPost && target?.kind === 'github_pr' && findings.length > 0 ? (
          <PostBar shareId={shareId} notes={notes} findings={findings} target={target} mode={mode} />
        ) : null,
      toggleStatus: (id, status) => {
        if (!kept.has(id)) return;
        const next = statusOf(id) === status ? 'open' : status;
        const name = shortHeadline(findings, id);
        // The button can be off screen, so a key is answered where everybody looks. It names the finding, because that
        // need not be the one that is open.
        void notify('success', `${next === 'open' ? 'Open again' : HANDLED_LABELS[next]}: ${name}`);
        void notes.setStatus(id, next).then((failure) => {
          if (failure !== null) void notify('error', `${name}: ${failure}`);
        });
      },
    };
  }, [running, findings, marks, notes, target, onSay, canPost, shareId, mode]);

  // Before the page is painted, so nothing private is seen a moment longer than the sign-in lasts.
  useLayoutEffect(() => onChange(account), [account, onChange]);
  useLayoutEffect(() => () => onChange(null), [onChange]);
  return null;
}

/** Without a title it is the text of the finding, which can be long. */
function shortHeadline(findings: AccountReviewProps['findings'], id: string): string {
  const view = findings.find(({ finding }) => finding.id === id);
  const headline = view === undefined ? id : findingHeadline(view.finding).replace(/\.$/, '');
  return headline.length <= 80 ? headline : `${headline.slice(0, 80).trimEnd()}…`;
}
