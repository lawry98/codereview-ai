import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createReviewNotes } from '@/components/account/review/review-notes';
import type { FindingTriage } from '@/lib/account-protocol';

const NOTE: FindingTriage = { status: 'open', statusAt: null, comments: [], posted: null };
const NOW = '2026-12-29T14:20:00.000Z';

/** Answers in the order the requests were made, each when the test says so. */
let waiting: { path: string; sent: unknown; answer: (body: unknown, status?: number) => void; lose: () => void }[] = [];
const next = (path: string) => {
  const at = waiting.findIndex((request) => request.path.endsWith(path));
  if (at === -1) throw new Error(`Nothing was asked of ${path}`);
  return waiting.splice(at, 1)[0];
};
const take = (path: string) => next(path).answer;
const arrive = () => new Promise((resolve) => setTimeout(resolve));

beforeEach(() => {
  waiting = [];
  vi.stubGlobal('fetch', (path: string, { body: sent }: { body?: string }) => {
    return new Promise((resolve, reject) => {
      waiting.push({
        path,
        sent: sent === undefined ? null : JSON.parse(sent),
        answer: (body, status) => resolve(Response.json(body, { status })),
        lose: () => reject(new TypeError('Failed to fetch')),
      });
    });
  });
});
afterEach(() => vi.unstubAllGlobals());

const create = () => createReviewNotes({ runId: 'run', triage: {}, onSignedOut: () => undefined });
const run = (triage: Record<string, FindingTriage>) => ({ owned: true, posting: 'possible', triage });

describe('reading the notes again', () => {
  it('does not put back what was saved while the answer was on its way', async () => {
    const notes = create();
    const reading = notes.refresh();
    const old = take('/runs/run');
    const saving = notes.setStatus('f1', 'resolved');
    take('/f1/status')({ ...NOTE, status: 'resolved', statusAt: NOW });
    await saving;
    notes.write('f2', 'Kept.');
    const commenting = notes.saveComment('f2');
    take('/f2/comments')({ id: 'c1', text: 'Kept.', at: NOW });
    await commenting;

    old(run({ f3: { ...NOTE, status: 'dismissed', statusAt: NOW } }));
    await arrive();
    expect(notes.markOf('f1').status).toBe('resolved');
    expect(notes.markOf('f2').comments).toHaveLength(1);
    expect(notes.markOf('f3').status).toBe('open');

    // The answer was out of date, so it was asked for once more.
    take('/runs/run')(run({ f1: { ...NOTE, status: 'resolved', statusAt: NOW }, f3: { ...NOTE, status: 'dismissed', statusAt: NOW } }));
    expect(await reading).toBe(true);
    expect(notes.markOf('f3').status).toBe('dismissed');
  });

  it('keeps a change that is still on its way', async () => {
    const notes = create();
    const saving = notes.setStatus('f1', 'dismissed');
    const reading = notes.refresh();
    take('/runs/run')(run({ f1: NOTE }));
    await reading;
    expect(notes.markOf('f1').status).toBe('dismissed');
    take('/f1/status')({ ...NOTE, status: 'dismissed', statusAt: NOW });
    expect(await saving).toBeNull();
    expect(notes.markOf('f1').status).toBe('dismissed');
  });
});

describe('a comment without an answer', () => {
  const comment = (id: string, text: string) => ({ id, text, at: NOW });
  /** Saves the text, and the connection is lost before the answer. What was sent. */
  async function saveAndLose(notes: ReturnType<typeof create>, text: string) {
    notes.write('f1', text);
    const saving = notes.saveComment('f1');
    const { sent, lose } = next('/f1/comments');
    lose();
    await arrive();
    return { saving, first: comment((sent as { id: string }).id, text) };
  }
  const texts = (notes: ReturnType<typeof create>) => notes.markOf('f1').comments.map(({ text }) => text);

  it.each([
    ['could not be looked for', () => next('/runs/run').lose()],
    ['was not there yet', () => take('/runs/run')(run({}))],
  ])('shows up beside the corrected one when it %s', async (_case, look) => {
    const notes = create();
    const { saving, first } = await saveAndLose(notes, 'Chekc the owner');
    look();
    expect(await saving).toBe(false);
    expect(notes.formOf('f1').draft).toMatchObject({ text: 'Chekc the owner', error: 'The connection was lost. Try again.' });

    notes.write('f1', 'Check the owner');
    const again = notes.saveComment('f1');
    const second = comment('c2', 'Check the owner');
    take('/f1/comments')(second);
    expect(await again).toBe(true);
    take('/runs/run')(run({ f1: { ...NOTE, comments: [first, second] } }));
    await arrive();
    expect(texts(notes)).toEqual(['Chekc the owner', 'Check the owner']);

    // Nothing is in doubt any more.
    notes.write('f1', 'One more');
    const third = notes.saveComment('f1');
    take('/f1/comments')(comment('c3', 'One more'));
    await third;
    expect(waiting).toEqual([]);
  });

  it('shows up when the person gives up on it', async () => {
    const notes = create();
    const { saving, first } = await saveAndLose(notes, 'Only once');
    next('/runs/run').lose();
    await saving;
    notes.discard('f1');
    take('/runs/run')(run({ f1: { ...NOTE, comments: [first] } }));
    await arrive();
    expect(texts(notes)).toEqual(['Only once']);
    expect(notes.formOf('f1').draft).toBeNull();
  });

  it('leaves no form behind once it turns out to be stored', async () => {
    const notes = create();
    const { saving, first } = await saveAndLose(notes, 'On the first');
    next('/runs/run').lose();
    await saving;
    // Two others that are being written: one is new, and one is on its way.
    notes.write('f3', 'Not sent yet');
    notes.write('f2', 'On the second');
    const second = notes.saveComment('f2');
    take('/f2/comments')(comment('c2', 'On the second'));
    await second;
    notes.write('f2', 'One more');
    void notes.saveComment('f2');
    const { id } = next('/f2/comments').sent as { id: string };
    take('/runs/run')(run({ f1: { ...NOTE, comments: [first] }, f2: { ...NOTE, comments: [comment(id, 'One more')] } }));
    await arrive();
    expect(texts(notes)).toEqual(['On the first']);
    expect(notes.formOf('f1').draft).toBeNull();
    expect(notes.formOf('f2').draft).toMatchObject({ text: 'One more', saving: true });
    expect(notes.formOf('f3').draft).toMatchObject({ text: 'Not sent yet' });
  });

  it('is looked for also when the server says that it failed on the way', async () => {
    const notes = create();
    notes.write('f1', 'Only once');
    const saving = notes.saveComment('f1');
    const { sent, answer } = next('/f1/comments');
    answer({ code: 'unavailable', error: 'This did not work.' }, 503);
    await arrive();
    take('/runs/run')(run({ f1: { ...NOTE, comments: [comment((sent as { id: string }).id, 'Only once')] } }));
    expect(await saving).toBe(true);
    expect(texts(notes)).toEqual(['Only once']);
  });

  it('that was deleted is back when only the answer to Undo says that it failed', async () => {
    const notes = create();
    const deleted = comment('c1', 'Only once');
    const restoring = notes.restoreComment('f1', deleted);
    take('/f1/comments')({ code: 'unavailable', error: 'This did not work.' }, 503);
    await arrive();
    take('/runs/run')(run({ f1: { ...NOTE, comments: [deleted] } }));
    expect(await restoring).toBe(true);
    expect(notes.formOf('f1').deletions.size).toBe(0);
  });
});
