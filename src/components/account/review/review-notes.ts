import { accountRequest, type AccountFailure } from '@/lib/account-client';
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
  type StatusRequest,
} from '@/lib/account-protocol';

/** A comment that is being written. */
export interface Draft {
  text: string;
  saving: boolean;
  error: string | null;
}

/** What is going on in the notes of one finding, besides what is stored. */
export interface NoteForm {
  /** Why the last change of the status did not hold. */
  error: string | null;
  draft: Draft | null;
  /** Comments that are being deleted, or could not be. */
  deleting: ReadonlyMap<string, 'busy' | 'failed'>;
}

const NOTHING_NOTED: FindingTriage = Object.freeze({ status: 'open', statusAt: null, comments: [], posted: null });
const NOTHING_GOING_ON: NoteForm = Object.freeze({ error: null, draft: null, deleting: new Map() });

export type ReviewNotes = ReturnType<typeof createReviewNotes>;

/** The way on after a failure, as a sentence. */
function nextStep({ code, message }: AccountFailure): string {
  if (code === 'not_found') return GONE;
  return code === 'rate_limited' ? message : 'Try again.';
}
const GONE = 'This review is no longer in your reviews.';

/**
 * The owner's notes on one review: what the server has, what was just changed, and the text that is not sent yet. The
 * parts of the page read it with `useSyncExternalStore`. It lives as long as the sign-in, because `end` empties it.
 *
 * Every map and record in it is replaced when it changes, never written to.
 */
export function createReviewNotes({
  runId,
  triage,
  onSignedOut,
}: {
  runId: string;
  triage: Readonly<Record<string, FindingTriage>>;
  /** The server no longer knows this sign-in, so `lost` did not happen. */
  onSignedOut: (lost: string) => void;
}) {
  let marks: ReadonlyMap<string, FindingTriage> = new Map(Object.entries(triage));
  let forms: ReadonlyMap<string, NoteForm> = new Map();
  /** The status the server has, while a change of it is on its way. */
  const stored = new Map<string, Pick<FindingTriage, 'status' | 'statusAt'>>();
  const saving = new Map<string, Promise<string | null>>();
  let ended = false;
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
    setForm(id, { draft: { text: '', saving: false, error: null, ...formOf(id).draft, ...change } });

  /** Sends the status until the server has the one that is on the page: it can change again while a request is under way. */
  async function saveStatus(id: string): Promise<string | null> {
    for (;;) {
      const { status } = markOf(id);
      const json: StatusRequest = { status };
      const result = await accountRequest<FindingTriage>(findingStatusEndpoint(runId, id), { method: 'PUT', json });
      if (!result.ok && result.code === 'signed_out') onSignedOut('Your change was not saved.');
      if (ended) return null;
      if (!result.ok) {
        const way = nextStep(result);
        const before = stored.get(id);
        stored.delete(id);
        saving.delete(id);
        setMark(id, { ...before });
        setForm(id, { error: `Not saved. ${way}` });
        return way;
      }
      const now = { status: result.body.status, statusAt: result.body.statusAt };
      if (markOf(id).status === status) {
        stored.delete(id);
        saving.delete(id);
        setMark(id, now);
        return null;
      }
      stored.set(id, now);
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
    signedOut: onSignedOut,

    /**
     * Shows at once, and goes back when it could not be saved. Resolves to null when it was saved or there is nobody left
     * to tell, else to what to do about it.
     */
    setStatus(id: string, status: FindingStatus): Promise<string | null> {
      const { status: before, statusAt } = markOf(id);
      if (!stored.has(id)) stored.set(id, { status: before, statusAt });
      setForm(id, { error: null });
      setMark(id, { status, statusAt: status === 'open' ? null : new Date().toISOString() });
      const request = saving.get(id) ?? saveStatus(id);
      if (stored.has(id)) saving.set(id, request);
      return request;
    },

    /** Opens the form of a comment, or changes its text. */
    write: (id: string, text: string) => setDraft(id, { text, error: null }),
    discard: (id: string) => setForm(id, { draft: null }),

    /** Whether the comment is stored now. If not, its text stays in the form, with the reason. */
    async saveComment(id: string): Promise<boolean> {
      const draft = formOf(id).draft;
      if (draft === null || draft.saving) return false;
      if (draft.text.trim() === '') {
        setDraft(id, { error: 'Write something first.' });
        return false;
      }
      setDraft(id, { saving: true, error: null });
      const json: CommentRequest = { text: draft.text };
      const result = await accountRequest<CommentView>(commentsEndpoint(runId, id), { method: 'POST', json });
      if (!result.ok && result.code === 'signed_out') onSignedOut('Your comment was not saved.');
      if (ended) return false;
      if (!result.ok) {
        setDraft(id, { saving: false, error: result.code === 'not_found' ? GONE : result.message });
        return false;
      }
      setForm(id, { draft: null });
      setMark(id, { comments: [...markOf(id).comments, result.body] });
      return true;
    },

    async deleteComment(id: string, commentId: string): Promise<boolean> {
      const mark = (state: 'busy' | 'failed' | null) => {
        const deleting = new Map(formOf(id).deleting);
        if (state === null) deleting.delete(commentId);
        else deleting.set(commentId, state);
        setForm(id, { deleting });
      };
      mark('busy');
      const result = await accountRequest(commentEndpoint(runId, id, commentId), { method: 'DELETE' });
      if (!result.ok && result.code === 'signed_out') onSignedOut('Your comment was not deleted.');
      if (ended) return false;
      // One that is not there any more is what the person wanted.
      const gone = result.ok || result.code === 'not_found';
      mark(gone ? null : 'failed');
      if (gone) setMark(id, { comments: markOf(id).comments.filter((comment) => comment.id !== commentId) });
      return gone;
    },

    markPosted(ids: readonly string[], posted: NonNullable<FindingTriage['posted']>) {
      if (ended) return;
      const next = new Map(marks);
      for (const id of ids) next.set(id, { ...markOf(id), posted });
      marks = next;
      changed();
    },

    /** Reads everything again. A status that is on its way stays as it is on the page. */
    async refresh(): Promise<void> {
      const result = await accountRequest<AccountRunBody>(accountRunEndpoint(runId));
      if (ended || !result.ok || !result.body.owned) return;
      const next = new Map(Object.entries(result.body.triage));
      for (const id of stored.keys()) {
        const fresh = next.get(id) ?? NOTHING_NOTED;
        const { status, statusAt } = markOf(id);
        stored.set(id, { status: fresh.status, statusAt: fresh.statusAt });
        next.set(id, { ...fresh, status, statusAt });
      }
      marks = next;
      changed();
    },

    /** The sign-in is over, or the review left the page: nothing of it may stay in memory. */
    end() {
      ended = true;
      marks = new Map();
      forms = new Map();
      stored.clear();
    },
  };
}
