'use client';

import { useEffect, useId, useLayoutEffect, useRef, useSyncExternalStore, type KeyboardEvent, type RefObject } from 'react';
import { ExternalLink } from 'lucide-react';

import type { Draft, ReviewNotes } from '@/components/account/review/review-notes';
import FieldError from '@/components/launch/FieldError';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import type { Handled } from '@/components/workspace/handled';
import { MAX_COMMENT_CHARS } from '@/core/account/limits';
import type { ReviewTarget } from '@/core/source/types';
import type { FindingStatus, FindingTriage } from '@/lib/account-protocol';
import { formatDate, formatDateTime, pluralise } from '@/lib/format';
import { HANDLED_LABELS } from '@/lib/review-model';
import { targetUrl } from '@/lib/source-links';

const SAID: Readonly<Record<FindingStatus, string>> = {
  open: 'open again',
  resolved: 'resolved',
  dismissed: 'dismissed',
};

/** From here on the number of characters left is also spoken, once. */
const FEW_CHARACTERS = 200;

interface NotesProps {
  notes: ReviewNotes;
  findingId: string;
  onSay: (text: string) => void;
}

/** What the owner of a review noted on a finding, and how to change it: resolved or dismissed, posted, comments. */
export default function YourNotes({ target, ...props }: NotesProps & { target: ReviewTarget | null }) {
  const { notes, findingId, onSay } = props;
  const mark = () => notes.markOf(findingId);
  const form = () => notes.formOf(findingId);
  const { status, statusAt, comments, posted } = useSyncExternalStore(notes.subscribe, mark, mark);
  const { error, draft, deleting } = useSyncExternalStore(notes.subscribe, form, form);
  const writing = draft !== null;

  const root = useRef<HTMLDivElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);

  // The form was opened, or it went with the button that was pressed in it.
  const asked = useRef(false);
  const wasWriting = useRef(writing);
  useEffect(() => {
    if (writing === wasWriting.current) return;
    wasWriting.current = writing;
    if (writing) {
      if (asked.current) field.current?.focus();
    } else if (document.activeElement === document.body) {
      add.current?.focus();
    }
    asked.current = false;
  }, [writing]);

  // One of the two status buttons leaves with every change. When a key made the change, it can be the one with the focus.
  const hasFocus = useRef(false);
  useLayoutEffect(() => {
    if (!hasFocus.current || document.activeElement !== document.body) return;
    root.current?.querySelector<HTMLElement>('[data-status-button]')?.focus({ preventScroll: true });
  }, [status]);

  const press = (pressed: Handled) => {
    const to = status === 'open' ? pressed : 'open';
    onSay(`Finding ${findingId} ${SAID[to]}`);
    void notes.setStatus(findingId, to);
  };
  // The pressed button stays and becomes "Reopen", so it keeps the focus.
  const statusButton = (of: Handled, label: string) =>
    (status === 'open' || status === of) && (
      <Button key={of} type="button" variant="outline" size="sm" data-status-button onClick={() => press(of)}>
        {status === 'open' ? label : 'Reopen'}
      </Button>
    );

  const deleteComment = async (commentId: string) => {
    if (!(await notes.deleteComment(findingId, commentId))) return;
    onSay('Comment deleted');
    if (document.activeElement === document.body) (add.current ?? field.current)?.focus();
  };

  return (
    <div
      ref={root}
      onFocus={() => {
        hasFocus.current = true;
      }}
      onBlur={() => {
        hasFocus.current = false;
      }}
      className="space-y-3"
    >
      <div>
        <div className="flex flex-wrap items-center gap-2">
          {status !== 'open' && (
            <p className="mr-1 text-sm">
              <span className="font-semibold">{HANDLED_LABELS[status]}</span>{' '}
              {statusAt !== null && <span className="text-muted-foreground">{formatDate(statusAt)}</span>}
            </p>
          )}
          {statusButton('resolved', 'Resolve')}
          {statusButton('dismissed', 'Dismiss')}
          {!writing && (
            <Button
              ref={add}
              type="button"
              variant="quiet"
              size="sm"
              // Where it begins a line of its own, its words stand at the edge like everything else.
              className="@max-[600px]/pane:-ml-2"
              onClick={() => {
                asked.current = true;
                notes.write(findingId, '');
              }}
            >
              Add a comment
            </Button>
          )}
          <p className="ml-auto text-sm text-muted-foreground">Only you can see this.</p>
        </div>
        {error !== null && <FieldError className="mt-1.5">{error}</FieldError>}
      </div>
      {posted !== null && <Posted posted={posted} target={target} />}
      {comments.length > 0 && (
        <ul role="list" aria-label="Your comments" className="space-y-2.5">
          {comments.map(({ id, text, at }) => {
            const state = deleting.get(id);
            const time = formatDateTime(at);
            return (
              <li key={id}>
                <p className="max-w-[74ch] [overflow-wrap:anywhere] whitespace-pre-line">{text}</p>
                <p className="mt-0.5 flex flex-wrap gap-x-3 text-sm text-muted-foreground">
                  <time dateTime={at}>{time}</time>{' '}
                  <Button
                    type="button"
                    variant="link"
                    size="sm"
                    loading={state === 'busy'}
                    aria-label={`${state === 'busy' ? 'Deleting' : 'Delete'} the comment from ${time}`}
                    onClick={() => void deleteComment(id)}
                  >
                    {state === 'busy' ? 'Deleting' : 'Delete'}
                  </Button>{' '}
                  {state === 'failed' && (
                    <span role="alert" className="text-destructive">
                      Not deleted. Try again.
                    </span>
                  )}
                </p>
              </li>
            );
          })}
        </ul>
      )}
      {draft !== null && <CommentForm {...props} draft={draft} fieldRef={field} />}
    </div>
  );
}

/** Whether it is on the pull request. */
function Posted({
  posted: { url, unconfirmed },
  target,
}: {
  posted: NonNullable<FindingTriage['posted']>;
  target: ReviewTarget | null;
}) {
  const pullRequest = target?.kind === 'github_pr' ? targetUrl(target) : null;
  const href = unconfirmed ? pullRequest : (url ?? pullRequest);
  return (
    <p className="text-sm">
      {unconfirmed ? 'GitHub did not confirm this post.' : 'Posted to the pull request.'}{' '}
      {href !== null && (
        <Button asChild variant="link" size="sm">
          <a href={href} target="_blank" rel="noopener noreferrer">
            {unconfirmed ? 'Check the pull request' : 'Open on GitHub'}
            <ExternalLink aria-hidden />{' '}
            <span className="sr-only">{unconfirmed ? 'on GitHub, in a new tab' : 'in a new tab'}</span>
          </a>
        </Button>
      )}
    </p>
  );
}

function CommentForm({
  notes,
  findingId,
  draft: { text, saving, error },
  fieldRef,
  onSay,
}: NotesProps & { draft: Draft; fieldRef: RefObject<HTMLTextAreaElement | null> }) {
  const id = useId();
  const left = MAX_COMMENT_CHARS - text.length;
  const warned = useRef(left <= FEW_CHARACTERS);

  const save = async () => {
    if (text.trim() === '') fieldRef.current?.focus();
    if (await notes.saveComment(findingId)) onSay('Comment saved');
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      // Not to the list: that is where Esc leads from the rest of the note.
      event.preventDefault();
      if (text === '') notes.discard(findingId);
    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void save();
    }
  };

  return (
    <form
      noValidate
      className="max-w-[74ch]"
      onKeyDown={onKeyDown}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium">
        Comment
      </label>
      <Textarea
        ref={fieldRef}
        id={id}
        rows={3}
        value={text}
        maxLength={MAX_COMMENT_CHARS}
        readOnly={saving}
        aria-invalid={error !== null || undefined}
        aria-describedby={error === null ? `${id}-left` : `${id}-error ${id}-left`}
        onChange={({ target: { value } }) => {
          const rest = MAX_COMMENT_CHARS - value.length;
          if (rest <= FEW_CHARACTERS && !warned.current) onSay(`${pluralise(rest, 'character')} left`);
          warned.current = rest <= FEW_CHARACTERS;
          notes.write(findingId, value);
        }}
      />
      {error !== null && (
        <FieldError id={`${id}-error`} className="mt-1.5">
          {error}
        </FieldError>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button type="submit" variant="outline" size="sm" loading={saving}>
          {saving ? 'Saving' : 'Save comment'}
        </Button>
        <Button type="button" variant="quiet" size="sm" disabled={saving} onClick={() => notes.discard(findingId)}>
          Cancel
        </Button>
        <p id={`${id}-left`} className="ml-auto text-sm text-muted-foreground">
          {pluralise(left, 'character')} left
        </p>
      </div>
    </form>
  );
}
