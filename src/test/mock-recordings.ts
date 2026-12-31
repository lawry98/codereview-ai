/**
 * Recordings with content that a test can rely on: what `npm run record` makes with the Mock provider, made anew by the
 * test itself. The files in `demo/recordings/` are not for that, because a run of a real model may replace them.
 */
import { listDemoExamples } from '@/core/demo/catalog';
import { demoRecordingId } from '@/core/demo/schema';
import { getConfig } from '@/core/config';
import { createMockProvider } from '@/core/llm/mock';
import { recordRun } from '@/core/runs/record';
import type { RunRecording } from '@/core/runs/recording';

/** A multi-agent recording of every example, by slug. No key, no network. */
export async function mockRecordings(): Promise<Map<string, RunRecording>> {
  const config = getConfig({});
  const provider = createMockProvider();
  const recordings = new Map<string, RunRecording>();
  for (const { slug } of listDemoExamples()) {
    const id = demoRecordingId(slug);
    recordings.set(slug, await recordRun({ demo: slug }, { provider, id, config, mode: 'multi-agent' }));
  }
  return recordings;
}
