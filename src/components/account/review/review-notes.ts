import { accountRequest, type AccountFailure, type AccountRequestInit, type AccountResult } from '@/lib/account-client';
import {
  accountRunEndpoint,
  type AccountRunBody,
  commentEndpoint,
  type CommentRequest,
  commentsEndpoint,
  type CommentView,
  type FindingStatus,
  findingStatusEndpoint,
  type FindingTriage,
  newCommentId,
  type StatusRequest,
} from '@/lib/account-protocol';
import { getClientSession } from '@/lib/session-client';

/** A comment that is being written. */
export interface Draft {
  text: string;
  saving: boolean;
  error: string | null;
  /** What the server knows it by. The same text keeps it, so that sending it once more does not store it twice. */
  id: string;
}

/**
 * Where a comment is on its way out: being deleted, `failed`, or gone. A deleted one stays here with its text for as long
 * as its note is open, so that it can be put back (`restoring`, `not_restored`).
 */
export type Deletion = 'busy' | 'failed' | 'deleted' | 'restoring' | 'not_restored';

/** What is going on in the notes of one finding, besides what is stored. */
export interface NoteForm {
  /** Why the last change of the status did not hold. */
  error: string | null;
  draft: Draft | null;
  deletions: ReadonlyMap<string, { state: Deletion; comment: CommentView }>;
}

/** The sign-in is over: what did not happen because of it, and the comments that were not sent, which nobody else has. */
export interface SignedOut {
  lost: string;
  unsent: readonly string[];
}

const NOTHING_NOTED: FindingTriage = Object.freeze({ status: 'open', statusAt: null, comments: [], posted: null });
const NOTHING_GOING_ON: NoteForm = Object.freeze({ error: null, draft: null, deletions: new Map() });

export type ReviewNotes = ReturnType<typeof createReviewNotes>;

const GONE = 'This review is no longer in your reviews.';

/** What to do about a failure, as a sentence. */
function nextStep({ code, message }: AccountFailure): string {
  if (code === 'not_found') return GONE;
  return code === 'rate_limited' ? message : 'Try again.';
}

/** Nobody said whether the request did its work: there was no answer, or only that something failed on the way. */
const isInDoubt = (result: AccountResult<unknown>): boolean =>
  !result.ok && (result.code === 'network' || result.code === 'unavailable');

/**
 * The owner's notes on one review: what the server has, what was just changed, and the text that is not sent yet. The
 * parts of the page read it with `useSyncExternalStore`. It lives as long as the sign-in, because `end` empties it.
 *
 * Every map and record in it is replaced when it changes, never written to.
 *
 * A request without an answer may have done its work. So before anything is said about it, the notes are read again.
 */
export function createReviewNotes({
  runId,
  triage,
  onSignedOut,
}: {
  runId: string;
  triage: Readonly<Record<string, FindingTriage>>;
  /** The server no longer knows this sign-in. */
  onSignedOut: (what: SignedOut) => void;
}) {
  let marks: ReadonlyMap<string, FindingTriage> = new Map(Object.entries(triage));
  let forms: ReadonlyMap<string, NoteForm> = new Map();
  /** The status the server has, while a change of it is on its way. */
  const stored = new Map<string, Pick<FindingTriage, 'status' | 'statusAt'>>();
  const saving = new Map<string, Promise<string | null>>();
  /** Counts what the server has stored since. An answer that was read before the last of these is out of date. */
  let changes = 0;
  /** A comment was sent, and nobody knows whether it is stored. If it is, the page has to show it sooner or later. */
  let commentInDoubt = false;
  let ended = false;
  let pending = 0;
  let unsent: readonly string[] = [];
  const listeners = new Set<() => void>();
  const changed = () => listeners.forEach((listener) => listener());

  const markOf = (id: string) => marks.get(id) ?? NOTHING_NOTED;
  const formOf = (id: string) => forms.get(id) ?? NOTHING_GOING_ON;
  const setMark = (id: string, change: Partial<FindingTriage>) => {
    marks = new Map(marks).set(id, { ...markOf(id), ...change });
    changed();
  };
  const setForm = (id: string, change: Partial<NoteForm>) => {
    forms = new Map(forms).set(id, { ...formOf(id), ...change });
    changed();
  };
  const setDraft = (id: string, change: Partial<Draft>) =>
    setForm(id, { draft: { text: '', saving: false, error: null, id: newCommentId(), ...formOf(id).draft, ...change } });
  const setDeletion = (id: string, comment: CommentView, state: Deletion | null) => {
    const deletions = new Map(formOf(id).deletions);
    if (state === null) deletions.delete(comment.id);
    else deletions.set(comment.id, { state, comment });
    setForm(id, { deletions });
  };
  const addComment = (id: string, comment: CommentView) =>
    setMark(id, { comments: [...markOf(id).comments.filter((other) => other.id !== comment.id), comment] });

  /** `lost`: what did not happen, should the sign-in turn out to be over. */
  async function request<T>(path: string, init: AccountRequestInit, lost: string): Promise<AccountResult<T>> {
    pending += 1;
    const result = await accountRequest<T>(path, init);
    pending -= 1;
    if (!result.ok && result.code === 'signed_out') onSignedOut({ lost, unsent });
    if (pending === 0) unsent = [];
    return result;
  }

  /**
   * Reads everything again; false when there was no answer. A status that is on its way stays as it is on the page. When
   * something was stored meanwhile, the answer can be from before it, so it is asked for once more.
   */
  async function refresh(): Promise<boolean> {
    for (;;) {
      const before = changes;
      const result = await accountRequest<AccountRunBody>(accountRunEndpoint(runId));
      if (ended || !result.ok || !result.body.owned) return false;
      if (before !== changes) continue;
      const next = new Map(Object.entries(result.body.triage));
      for (const id of stored.keys()) {
        const fresh = next.get(id) ?? NOTHING_NOTED;
        const { status, statusAt } = markOf(id);
        stored.set(id, { status: fresh.status, statusAt: fresh.statusAt });
        next.set(id, { ...fresh, status, statusAt });
      }
      marks = next;
      commentInDoubt = false;
      // A comment that is stored after all needs no form any more, nor its "Try again".
      for (const [id, { draft }] of forms) {
        const isStored = draft !== null && !draft.saving && markOf(id).comments.some((comment) => comment.id === draft.id);
        if (isStored) setForm(id, { draft: null });
      }
      changed();
      return true;
    }
  }

  /**
   * Sends the status until the server has the one that is on the page: it can change again while a request is under way.
   * Resolves to why the last one did not hold, or to null.
   */
  async function saveStatus(id: string): Promise<string | null> {
    for (;;) {
      const { status } = markOf(id);
      const json: StatusRequest = { status };
      const path = findingStatusEndpoint(runId, id);
      const result = await request<FindingTriage>(path, { method: 'PUT', json }, 'Your change was not saved.');
      if (ended) return null;
      if (result.ok) {
        changes += 1;
        stored.set(id, { status: result.body.status, statusAt: result.body.statusAt });
      }
      const isKnown = result.ok || result.code !== 'network' || (await refresh());
      if (ended) return null;

      const now = stored.get(id) ?? markOf(id);
      const isStored = result.ok || (result.code === 'network' && isKnown && now.status === status);
      // Another one was chosen meanwhile.
      if (isStored && markOf(id).status !== status) continue;
      // Without the last part the person has gone back to what the server has, and nothing is missing.
      const isRefused = !result.ok && !isStored && !(isKnown && now.status === markOf(id).status);
      stored.delete(id);
      saving.delete(id);
      setMark(id, now);
      if (!isRefused) return null;
      const error = isKnown ? `Status not saved. ${nextStep(result)}` : result.message;
      setForm(id, { error });
      return error;
    }
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** By finding, only those with something noted. A new map whenever one of them changes. */
    marks: () => marks,
    markOf,
    formOf,
    request,
    refresh,

    /**
     * Shows at once, and goes back when it could not be saved. Resolves to null when it was saved or there is nobody left
     * to tell, else to what happened and what to do about it.
     */
    setStatus(id: string, status: FindingStatus): Promise<string | null> {
      const { status: before, statusAt } = markOf(id);
      if (!stored.has(id)) stored.set(id, { status: before, statusAt });
      setForm(id, { error: null });
      setMark(id, { status, statusAt: status === 'open' ? null : new Date().toISOString() });
      const running = saving.get(id) ?? saveStatus(id);
      saving.set(id, running);
      return running;
    },

    /** Opens the form of a comment, or changes its text. */
    write(id: string, text: string) {
      const isSame = formOf(id).draft?.text === text;
      setDraft(id, isSame ? { error: null } : { text, error: null, id: newCommentId() });
    },
    discard(id: string) {
      setForm(id, { draft: null });
      if (commentInDoubt) void refresh();
    },
    /** Says why the text cannot be sent as it is. */
    refuse: (id: string, error: string) => setDraft(id, { error }),

    /** Whether the comment is stored now. If not, its text stays in the form, with the reason. */
    async saveComment(id: string): Promise<boolean> {
      const draft = formOf(id).draft;
      if (draft === null || draft.saving) return false;
      setDraft(id, { saving: true, error: null });
      const json: CommentRequest = { id: draft.id, text: draft.text };
      const path = commentsEndpoint(runId, id);
      const result = await request<CommentView>(path, { method: 'POST', json }, 'Your comment was not saved.');
      if (ended) return false;
      if (result.ok) {
        changes += 1;
        addComment(id, result.body);
        // The text can have been corrected since, which made it another comment. Then the first one shows up beside it.
        if (commentInDoubt) void refresh();
      } else {
        if (isInDoubt(result)) await refresh();
        if (ended) return false;
        if (!markOf(id).comments.some((comment) => comment.id === draft.id)) {
          // Also when it was looked for: the request can still arrive.
          if (isInDoubt(result)) commentInDoubt = true;
          setDraft(id, { saving: false, error: result.code === 'not_found' ? GONE : result.message });
          return false;
        }
      }
      setForm(id, { draft: null, error: null });
      return true;
    },

    async deleteComment(id: string, comment: CommentView): Promise<boolean> {
      setDeletion(id, comment, 'busy');
      const path = commentEndpoint(runId, id, comment.id);
      const result = await request(path, { method: 'DELETE' }, 'Your comment was not deleted.');
      if (!result.ok && result.code === 'network') await refresh();
      if (ended) return false;
      if (result.ok) changes += 1;
      // One that is not there any more is what the person wanted.
      const isGone =
        result.ok || result.code === 'not_found' || !markOf(id).comments.some((other) => other.id === comment.id);
      if (isGone) {
        setMark(id, { comments: markOf(id).comments.filter((other) => other.id !== comment.id) });
        setForm(id, { error: null });
      }
      setDeletion(id, comment, isGone ? 'deleted' : 'failed');
      return isGone;
    },

    /** Saves a deleted comment again. Its date is that of now. */
    async restoreComment(id: string, comment: CommentView): Promise<boolean> {
      setDeletion(id, comment, 'restoring');
      const json: CommentRequest = { id: comment.id, text: comment.text };
      const path = commentsEndpoint(runId, id);
      const result = await request<CommentView>(path, { method: 'POST', json }, 'Your comment was not put back.');
      if (isInDoubt(result)) await refresh();
      if (ended) return false;
      if (result.ok) {
        changes += 1;
        addComment(id, result.body);
      }
      const isBack = markOf(id).comments.some((other) => other.id === comment.id);
      setDeletion(id, comment, isBack ? null : 'not_restored');
      return isBack;
    },

    /** The note was closed: what failed in it is old news by the next time, and what was deleted stays deleted. */
    close(id: string) {
      if (ended) return;
      const { error, deletions } = formOf(id);
      const open = [...deletions].filter(([, { state }]) => state === 'busy' || state === 'restoring');
      if (error !== null || open.length !== deletions.size) setForm(id, { error: null, deletions: new Map(open) });
    },

    markPosted(ids: readonly string[], posted: NonNullable<FindingTriage['posted']>) {
      if (ended) return;
      changes += 1;
      const next = new Map(marks);
      for (const id of ids) next.set(id, { ...markOf(id), posted });
      marks = next;
      changed();
    },

    /**
     * The sign-in is over, or the review left the page: nothing of it may stay in memory. Only when the server ended the
     * sign-in, unsent text is kept until the request that found out has said so.
     */
    end() {
      const session = getClientSession();
      const byServer = session.state === 'signed_out' && !session.leaving;
      if (byServer && pending > 0) {
        unsent = [...forms.values()].flatMap(({ draft }) => (draft === null || draft.text.trim() === '' ? [] : draft.text));
      }
      ended = true;
      marks = new Map();
      forms = new Map();
      stored.clear();
    },
  };
}
