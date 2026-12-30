import { describe, expect, it } from 'vitest';

import { getBundledRecording, listDemoExamples } from '@/core/demo/catalog';
import { LINE_TOLERANCE } from '@/core/evals/rules';
import type { RunRecording } from '@/core/runs/recording';
import { matchPlantedBugs } from '@/lib/planted-bugs';
import { buildReviewModel } from '@/lib/review-model';
import { mockRecordings } from '@/test/mock-recordings';

/** How many planted bugs the Mock provider's run of each example reports, and with which finding. */
const FOUND: Record<string, Record<string, string>> = {
  'ts-sql-injection': { b1: 'f5' },
};

const MOCK_RUNS = await mockRecordings();
const keptOf = (recording: RunRecording) =>
  buildReviewModel({ events: recording.events, status: 'done', error: null }).kept;

describe('matchPlantedBugs', () => {
  it.each(listDemoExamples())("scores the Mock provider's run of $slug with the rule of the evals", async (example) => {
    const found = await matchPlantedBugs(example.bugs, keptOf(MOCK_RUNS.get(example.slug)!));
    expect(Object.fromEntries(found)).toEqual(FOUND[example.slug] ?? {});
    expect(example.bugs).toHaveLength(example.bugCount);
  });

  it.each(listDemoExamples())('matches only findings at the planted bugs in the bundled recording of $slug', async (example) => {
    const kept = keptOf(getBundledRecording(example.recordingId!)!);
    const found = await matchPlantedBugs(example.bugs, kept);
    expect(new Set(found.values()).size).toBe(found.size);
    for (const [bugId, findingId] of found) {
      const bug = example.bugs.find(({ id }) => id === bugId)!;
      const { file, line, endLine } = kept.find((view) => view.finding.id === findingId)!.finding;
      expect(file).toBe(bug.file);
      expect(line).toBeLessThanOrEqual(bug.endLine + LINE_TOLERANCE);
      expect(endLine ?? line).toBeGreaterThanOrEqual(bug.startLine - LINE_TOLERANCE);
    }
  });
});
