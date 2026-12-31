'use client';

import { useId, useState } from 'react';

import FactRow from '@/components/account/FactRow';
import { Loading } from '@/components/account/states';
import FieldError from '@/components/launch/FieldError';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import type { ReviewMode } from '@/core/events';
import { accountRequest } from '@/lib/account-client';
import { SETTINGS_ENDPOINT, type SettingsBody, type SettingsRequest, type Viewer } from '@/lib/account-protocol';
import { getClientSession, setClientSession } from '@/lib/session-client';

/** The account's default for the multi-agent switch. It moves at once and goes back when the server did not keep it. */
export default function ReviewModeRow({ viewer }: { viewer: Viewer | null }) {
  const id = useId();
  /** What the person wants while the server does not have it yet. */
  const [wanted, setWanted] = useState<ReviewMode | null>(null);
  const [outcome, setOutcome] = useState<'saved' | { error: string } | null>(null);
  const [save] = useState(createSaver);

  const change = async (reviewMode: ReviewMode) => {
    setWanted(reviewMode);
    setOutcome(null);
    const result = await save(reviewMode);
    if (result === 'superseded') return;
    setWanted(null);
    setOutcome(result.ok ? 'saved' : { error: `Not saved. ${result.code === 'rate_limited' ? result.message : 'Try again.'}` });
  };

  const failed = outcome !== null && outcome !== 'saved';
  return (
    <FactRow
      title="Multi-agent review"
      control={
        viewer === null ? (
          <Loading>
            <Skeleton className="mt-0.5 h-5 w-[2.125rem] rounded-full" />
          </Loading>
        ) : (
          <Switch
            aria-label="Multi-agent review by default"
            aria-describedby={failed ? `${id}-error` : undefined}
            checked={(wanted ?? viewer.reviewMode) === 'multi-agent'}
            onCheckedChange={(on) => void change(on ? 'multi-agent' : 'single-agent')}
            className="mt-0.5"
          />
        )
      }
    >
      Start with the multi-agent switch on. You can still turn it off for one review.
      <p role="status" className="sr-only">
        {outcome === 'saved' && 'Saved'}
      </p>
      {failed && (
        <FieldError id={`${id}-error`} className="mt-1">
          {outcome.error}
        </FieldError>
      )}
    </FactRow>
  );
}

type SaveResult = Awaited<ReturnType<typeof accountRequest<SettingsBody>>>;

/**
 * Sends one change after the other, and of those that wait only the last: two at once could arrive in the wrong order. Each
 * call ends as `superseded` when a later one took over.
 */
function createSaver() {
  let latest = 0;
  let queue: Promise<unknown> = Promise.resolve();

  return (reviewMode: ReviewMode): Promise<SaveResult | 'superseded'> => {
    const turn = ++latest;
    const result = queue.then(async () => {
      if (turn !== latest) return 'superseded' as const;
      const json: SettingsRequest = { reviewMode };
      const answer = await accountRequest<SettingsBody>(SETTINGS_ENDPOINT, { method: 'PATCH', json });
      const session = getClientSession();
      // Every part of the page reads the default from here, the start page too.
      if (answer.ok && session.state === 'signed_in') {
        setClientSession({ state: 'signed_in', viewer: { ...session.viewer, reviewMode: answer.body.reviewMode } });
      }
      return turn === latest ? answer : ('superseded' as const);
    });
    queue = result;
    return result;
  };
}
