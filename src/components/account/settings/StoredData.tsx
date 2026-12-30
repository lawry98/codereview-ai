'use client';

import { useEffect, useState } from 'react';

import FactRow from '@/components/account/FactRow';
import DeleteDialog from '@/components/account/settings/DeleteDialog';
import { SettingsSection } from '@/components/account/settings/parts';
import type { LeaveAccount } from '@/components/account/settings/use-leave-account';
import { accountRequest, type AccountResult, endSession } from '@/lib/account-client';
import {
  ACCOUNT_DATA_ENDPOINT,
  DELETE_DATA_CONFIRMATION,
  DELETE_HISTORY_CONFIRMATION,
  type DeleteDataRequest,
  type DeleteHistoryRequest,
  type GithubRevokedBody,
  HISTORY_ENDPOINT,
  type HistoryBody,
  type SettingsBody,
} from '@/lib/account-protocol';
import { formatNumber, pluralise } from '@/lib/format';
import { daysAsMonths } from '@/lib/relative-time';

/** What the server keeps about the account, and how to get rid of it. */
export default function StoredData({
  known,
  keeps,
  leave,
}: {
  /** False while the page does not know who is signed in: no question stands open then. */
  known: boolean;
  keeps: SettingsBody['keeps'];
  leave: LeaveAccount;
}) {
  return (
    <SettingsSection id="data">
      <FactRow title="What is kept">
        Your last {formatNumber(keeps.maxReviews)} reviews for {daysAsMonths(keeps.days)}, your comments, and what you
        resolved or dismissed. A share link works for {pluralise(keeps.shareLinkDays, 'day')}. Your GitHub sign-in is
        stored encrypted until you sign out.
      </FactRow>
      <HistoryRow known={known} />
      <AccountDataRow known={known} leave={leave} />
    </SettingsSection>
  );
}

function HistoryRow({ known }: { known: boolean }) {
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleted, setDeleted] = useState(false);

  const remove = async () => {
    setDeleting(true);
    setError(null);
    const json: DeleteHistoryRequest = { confirm: DELETE_HISTORY_CONFIRMATION };
    const result = await accountRequest(HISTORY_ENDPOINT, { method: 'DELETE', json });
    setDeleting(false);
    if (!result.ok) return setError(result.message);
    setDeleted(true);
    setOpen(false);
  };

  return (
    <FactRow
      title="Review history"
      control={
        <DeleteDialog
          open={open && known}
          onOpenChange={(next) => {
            setOpen(next);
            setError(null);
            if (next) setDeleted(false);
          }}
          title="Delete your review history?"
          action="Delete history"
          description={<WhatGoes />}
          deleting={deleting}
          error={error}
          onDelete={() => void remove()}
        />
      }
    >
      Deletes your list of reviews, your notes, and the share links of those reviews.
      <p role="status" className="text-foreground not-empty:mt-1">
        {deleted && 'Your history is deleted.'}
      </p>
    </FactRow>
  );
}

/** With the number of reviews as soon as it is known. It is only asked for here, and it goes with the question. */
function WhatGoes() {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void accountRequest<HistoryBody>(HISTORY_ENDPOINT, { signal: controller.signal }).then(
      (result) => result.ok && setCount(result.body.items.length),
    );
    return () => controller.abort();
  }, []);

  const what =
    count === 1
      ? '1 review, your notes on it and its share link are deleted.'
      : `${count ? pluralise(count, 'review') : 'Your reviews'}, your notes on them and their share links are deleted.`;
  return <>{what} Reviews already posted to GitHub stay there. It cannot be undone.</>;
}

function AccountDataRow({ known, leave }: { known: boolean; leave: LeaveAccount }) {
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const remove = async () => {
    setDeleting(true);
    setError(null);
    const failure = await leave('deleted', deleteAccountData);
    if (failure === null) return;
    setDeleting(false);
    setError(failure.message);
  };

  return (
    <FactRow
      title="Account data"
      control={
        <DeleteDialog
          open={open && known}
          onOpenChange={(next) => {
            setOpen(next);
            setError(null);
          }}
          title="Delete your account data?"
          action="Delete account data"
          description="Your reviews, notes, share links and settings are deleted, and you are signed out on every device. What you posted to GitHub stays there. It cannot be undone."
          deleting={deleting}
          error={error}
          onDelete={() => void remove()}
        />
      }
    >
      Deletes everything above and your settings, and signs you out everywhere.
    </FactRow>
  );
}

async function deleteAccountData(): Promise<AccountResult<GithubRevokedBody>> {
  const json: DeleteDataRequest = { confirm: DELETE_DATA_CONFIRMATION };
  const result = await accountRequest<GithubRevokedBody>(ACCOUNT_DATA_ENDPOINT, { method: 'DELETE', json });
  if (result.ok) await endSession(result.body);
  return result;
}
