/**
 * /r/[id]: one saved review.
 *
 * `demo-<slug>` resolves to the bundled recording of a demo example, a 22-char share id to the sanitized run
 * `/api/review` stored (`getRun`); anything else, and expired runs, is a 404 (`not-found.tsx`). The page is the review
 * workspace on the finished run, rendered on the server: the result, every finding and, for a demo, its code are in
 * the HTML, so it is meaningful without JavaScript and to curl. "Replay" plays the run in the browser; `?speed=`
 * (clamped to 0.5..8) starts it on load. No key, no credits. Never indexed: share links can point at
 * private-repository runs.
 */
import { cache } from 'react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import RunReplay from '@/components/RunReplay';
import type { WorkspaceSource } from '@/components/workspace/ReviewWorkspace';
import { clampReplaySpeed, getConfig, getRun, getStore, listDemoExamples, type RunRecording } from '@/core';
import { DEMO_RECORDING_ID_PREFIX, type DemoExampleSummary } from '@/core/demo/schema';
import { exampleName } from '@/lib/demo-examples';
import type { DemoSourceBody } from '@/lib/demo-source';
import { getDemoSource } from '@/lib/demo-source.server';
import { matchPlantedBugs } from '@/lib/planted-bugs';
import { savedModel } from '@/lib/saved-review';

// Stored runs come from the shared store at request time: never prerendered.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ROBOTS: Metadata['robots'] = { index: false, follow: false };

export interface RunPageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** One lookup per request, shared by `generateMetadata` and the page. */
const loadRun = cache(async (id: string): Promise<RunRecording | null> => getRun(id, { store: getStore(getConfig()) }));

export async function generateMetadata({ params }: RunPageProps): Promise<Metadata> {
  const { id } = await params;
  const recording = await loadRun(id);
  return {
    title: recording ? `Review of ${titleOf(recording, exampleOf(recording))}` : 'Review not available',
    robots: ROBOTS,
  };
}

export default async function RunPage({ params, searchParams }: RunPageProps) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const recording = await loadRun(id);
  if (!recording) notFound();

  const example = exampleOf(recording);
  const speed = firstValue(query.speed);

  return (
    <RunReplay
      recording={recording}
      title={titleOf(recording, example)}
      kind={recording.id.startsWith(DEMO_RECORDING_ID_PREFIX) ? 'demo' : 'shared'}
      planted={await plantedOf(recording, example)}
      source={sourceOf(recording, demoSourceOf(recording))}
      autoplaySpeed={speed === undefined ? null : clampReplaySpeed(speed)}
    />
  );
}

/** The code of a demo run, bundled or shared: the one kind of target whose source this server has. Never its answers. */
function demoSourceOf({ target }: RunRecording): DemoSourceBody | null {
  return target?.kind === 'demo' ? getDemoSource(target.slug) : null;
}

/** The entry of a demo in the list of examples. Of its planted bugs, only their number may reach the page. */
function exampleOf({ target }: RunRecording): DemoExampleSummary | null {
  return target?.kind === 'demo' ? (listDemoExamples().find(({ slug }) => slug === target.slug) ?? null) : null;
}

/** How many bugs were planted, and how many the review found. Which ones, the visitor's browser asks for on request. */
async function plantedOf(
  recording: RunRecording,
  example: DemoExampleSummary | null,
): Promise<{ count: number; found: number } | null> {
  if (example === null || example.bugCount === 0) return null;
  const found = await matchPlantedBugs(example.bugs, savedModel(recording).kept);
  return { count: example.bugCount, found: found.size };
}

/** An example has the same name here as on the start page. */
function titleOf(recording: RunRecording, example: DemoExampleSummary | null): string {
  return example === null ? recording.label : exampleName(example);
}

function sourceOf({ target }: RunRecording, demo: DemoSourceBody | null): WorkspaceSource {
  if (demo !== null) return { kind: 'files', files: demo.files };
  return target === null || target.kind === 'demo' ? { kind: 'none' } : { kind: 'github', target, reviewed: null };
}

function firstValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
