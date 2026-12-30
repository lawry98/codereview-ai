'use client';

import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import { ExternalLink } from 'lucide-react';

import type { Deletion, Draft, ReviewNotes } from '@/components/account/review/review-notes';
import FieldError from '@/components/launch/FieldError';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import type { Handled } from '@/components/workspace/handled';
import { MAX_COMMENT_CHARS } from '@/core/account/limits';
import type { ReviewTarget } from '@/core/source/types';
import type { CommentView, FindingStatus, FindingTriage } from '@/lib/account-protocol';
import { formatDate, formatDateTime, pluralise } from '@/lib/format';
import { HANDLED_LABELS } from '@/lib/review-model';
import { targetUrl } from '@/lib/source-links';
import { cn } from '@/lib/utils';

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
  const { error, draft, deletions } = useSyncExternalStore(notes.subscribe, form, form);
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

  // What failed before this note was opened is not news. It goes when the note closes.
  const [errorBefore] = useState(error);
  useEffect(() => () => notes.close(findingId), [notes, findingId]);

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

  // A deleted comment keeps its place, with the way back.
  const shown = [
    ...comments.map((comment) => ({ comment, state: deletions.get(comment.id)?.state ?? null })),
    ...[...deletions.values()].filter(({ comment }) => !comments.some(({ id }) => id === comment.id)),
  ].sort((a, b) => Date.parse(a.comment.at) - Date.parse(b.comment.at));

  const deleteComment = async (comment: CommentView) => {
    if (await notes.deleteComment(findingId, comment)) onSay('Comment deleted');
  };
  const restoreComment = async (comment: CommentView) => {
    if (await notes.restoreComment(findingId, comment)) onSay('Comment is back');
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
          {/* In a narrow pane it stands beside the title of this row, where there is room for it. */}
          <p className="ml-auto text-sm text-muted-foreground @max-[600px]/pane:absolute @max-[600px]/pane:top-3 @max-[600px]/pane:right-0 @max-[600px]/pane:leading-(--lh-base)">
            Only you can see your notes.
          </p>
        </div>
        {error !== null &&
          (error === errorBefore ? (
            <p className="mt-1.5 text-sm text-destructive">{error}</p>
          ) : (
            <FieldError className="mt-1.5">{error}</FieldError>
          ))}
      </div>
      {posted !== null && <Posted posted={posted} target={target} />}
      {shown.length > 0 && (
        <ul role="list" aria-label="Your comments" className="space-y-2.5">
          {shown.map(({ comment, state }) => (
            <Comment
              key={comment.id}
              comment={comment}
              state={state}
              onDelete={() => void deleteComment(comment)}
              onRestore={() => void restoreComment(comment)}
            />
          ))}
        </ul>
      )}
      {draft !== null && <CommentForm {...props} draft={draft} fieldRef={field} />}
    </div>
  );
}

/** The start of a text, for the name of a button. */
function firstWords(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length <= 40 ? line : `${line.slice(0, 40).replace(/\s\S*$/, '')} …`;
}

/**
 * One comment, or the line in its place once it is deleted. The button stays the same one through all of it, so it keeps
 * the focus.
 */
function Comment({
  comment: { text, at },
  state,
  onDelete,
  onRestore,
}: {
  comment: CommentView;
  state: Deletion | null;
  onDelete: () => void;
  onRestore: () => void;
}) {
  const time = formatDateTime(at);
  const isGone = state === 'deleted' || state === 'restoring' || state === 'not_restored';
  const isBusy = state === 'busy' || state === 'restoring';
  const label = isGone ? (isBusy ? 'Putting back' : 'Undo') : isBusy ? 'Deleting' : 'Delete';
  const failure = state === 'failed' ? 'Not deleted.' : state === 'not_restored' ? 'Not put back.' : null;
  return (
    <li>
      {!isGone && <p className="max-w-[74ch] [overflow-wrap:anywhere] whitespace-pre-line">{text}</p>}
      <p className={cn('flex flex-wrap gap-x-3 text-sm text-muted-foreground', !isGone && 'mt-0.5')}>
        {isGone ? <span>Comment deleted.</span> : <time dateTime={at}>{time}</time>}{' '}
        <Button
          type="button"
          variant="link"
          size="sm"
          loading={isBusy}
          aria-label={`${label}${isGone && !isBusy ? ' deleting' : ''} the comment “${firstWords(text)}” from ${time}`}
          onClick={isGone ? onRestore : onDelete}
        >
          {label}
        </Button>{' '}
        {failure !== null && (
          <span role="alert" className="text-destructive">
            {failure} Try again.
          </span>
        )}
      </p>
    </li>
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

/** `1,959 characters left`, or `608 characters too many`: a pasted text is never cut without a word. */
function roomFor(left: number): string {
  return left < 0 ? `${pluralise(-left, 'character')} too many` : `${pluralise(left, 'character')} left`;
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
    if (saving) return;
    if (text.trim() !== '' && left >= 0) {
      if (await notes.saveComment(findingId)) onSay('Comment saved');
      return;
    }
    notes.refuse(findingId, left < 0 ? 'This comment is too long. Shorten it, then save it.' : 'Write something first.');
    fieldRef.current?.focus();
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
        readOnly={saving}
        aria-invalid={error !== null || left < 0 || undefined}
        aria-describedby={error === null ? `${id}-left` : `${id}-error ${id}-left`}
        onChange={({ target: { value } }) => {
          const rest = MAX_COMMENT_CHARS - value.length;
          // Once when it gets short, and once when it is too much.
          if (rest < 0 ? left >= 0 : rest <= FEW_CHARACTERS && !warned.current) onSay(roomFor(rest));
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
        <p
          id={`${id}-left`}
          className={cn('ml-auto text-sm', left < 0 ? 'font-medium text-destructive' : 'text-muted-foreground')}
        >
          {roomFor(left)}
        </p>
      </div>
    </form>
  );
}
