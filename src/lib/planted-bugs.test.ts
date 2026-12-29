import { describe, expect, it } from 'vitest';

import { listDemoExamples } from '@/core/demo/catalog';
import { getBundledRecording } from '@/core/demo/catalog';
import { buildReviewModel } from '@/lib/review-model';
import { matchPlantedBugs } from '@/lib/planted-bugs';

/** How many planted bugs each bundled recording reports. */
const FOUND: Record<string, Record<string, string>> = {
  'ts-sql-injection': { b1: 'f5' },
};

describe('matchPlantedBugs', () => {
  it.each(listDemoExamples())('scores the recording of $slug with the rule of the evals', async (example) => {
    const recording = getBundledRecording(example.recordingId!)!;
    const { kept } = buildReviewModel({ events: recording.events, status: 'done', error: null });
    const found = await matchPlantedBugs(example.bugs, kept);
    expect(Object.fromEntries(found)).toEqual(FOUND[example.slug] ?? {});
    expect(example.bugs).toHaveLength(example.bugCount);
  });
});
