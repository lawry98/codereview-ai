import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createReviewNotes } from '@/components/account/review/review-notes';
import type { FindingTriage } from '@/lib/account-protocol';

const NOTE: FindingTriage = { status: 'open', statusAt: null, comments: [], posted: null };
const NOW = '2026-12-29T14:20:00.000Z';

/** Answers in the order the requests were made, each when the test says so. */
let waiting: { path: string; answer: (body: unknown) => void }[] = [];
const take = (path: string) => waiting.splice(waiting.findIndex((request) => request.path.endsWith(path)), 1)[0].answer;
const arrive = () => new Promise((resolve) => setTimeout(resolve));

beforeEach(() => {
  waiting = [];
  vi.stubGlobal('fetch', (path: string) => new Promise((resolve) => waiting.push({ path, answer: (body) => resolve(Response.json(body)) })));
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
