'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';

import type { AccountReviewProps } from '@/components/account/review/AccountReviewLoader';
import PostBar from '@/components/account/review/PostBar';
import { createReviewNotes, type ReviewNotes } from '@/components/account/review/review-notes';
import SignInEnded from '@/components/account/review/SignInEnded';
import YourNotes from '@/components/account/review/YourNotes';
import type { WorkspaceAccount } from '@/components/workspace/workspace-account';
import { accountRequest } from '@/lib/account-client';
import { accountRunEndpoint, type AccountRunBody, REVIEWS_PATH } from '@/lib/account-protocol';
import { notify } from '@/lib/notify';
import { getClientSession, useClientSession } from '@/lib/session-client';

/**
 * What an account adds to a review, for as long as the sign-in lasts: everything private leaves the page together with it.
 * The header asks who is signed in, so this only waits for the answer.
 */
export default function AccountReview(props: AccountReviewProps) {
  const session = useClientSession();
  const login = session.state === 'signed_in' ? session.viewer.login : null;
  /** What did not happen because the sign-in had ended. */
  const [lost, setLost] = useState<string | null>(null);
  const onSignedOut = useCallback((what: string) => {
    const now = getClientSession();
    // Signing out was the person's own wish, and the page is about to go.
    if (now.state === 'signed_out' && !now.leaving) setLost(what);
  }, []);

  // A page that opens with a replay has no notes to show yet. Once they are there, a replay only puts them away.
  const [asked, setAsked] = useState(!props.running);
  if (!props.running && !asked) setAsked(true);

  if (login !== null) return asked && <SignedIn key={login} {...props} onSignedOut={onSignedOut} />;
  return lost !== null && <SignInEnded shareId={props.shareId} lost={lost} onClose={() => setLost(null)} />;
}

interface Props extends AccountReviewProps {
  /** A request was refused because the sign-in has ended: `lost` did not happen. The same function every time. */
  onSignedOut: (lost: string) => void;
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
 * Asks the server whose review it is. For one that is not the person's own nothing happens, and nothing says that there
 * could be more.
 */
function SignedIn(props: Props) {
  const { shareId, inHistory, onListed, onSignedOut } = props;
  const [own, setOwn] = useState<{ notes: ReviewNotes; canPost: boolean } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let notes: ReviewNotes | null = null;
    void loadRun(shareId, controller.signal).then((body) => {
      if (body === null || !body.owned || controller.signal.aborted) return;
      notes = createReviewNotes({ runId: shareId, triage: body.triage, onSignedOut });
      setOwn({ notes, canPost: body.posting === 'possible' });
    });
    return () => {
      controller.abort();
      notes?.end();
    };
  }, [shareId, onSignedOut]);

  const listed = own === null ? inHistory : true;
  useLayoutEffect(() => {
    if (listed === undefined) return;
    onListed(listed ? IN_YOUR_REVIEWS : 'Could not be added to your reviews.');
    return () => onListed(null);
  }, [listed, onListed]);

  return own !== null && <OwnReview {...props} {...own} />;
}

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
        // The button can be off screen, so a key is answered where everybody looks.
        void notify('success', `${id} ${next === 'open' ? 'open again' : next}`);
        void notes.setStatus(id, next).then((failed) => {
          if (failed !== null) void notify('error', `${id} was not saved. ${failed}`);
        });
      },
    };
  }, [running, findings, marks, notes, target, onSay, canPost, shareId, mode]);

  // Before the page is painted, so nothing private is seen a moment longer than the sign-in lasts.
  useLayoutEffect(() => onChange(account), [account, onChange]);
  useLayoutEffect(() => () => onChange(null), [onChange]);
  return null;
}
