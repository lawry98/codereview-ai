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
import { clampReplaySpeed, getConfig, getRun, getStore, type RunRecording } from '@/core';
import type { DemoSourceBody } from '@/lib/demo-source';
import { getDemoSource } from '@/lib/demo-source.server';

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
    title: recording ? `Review of ${titleOf(recording, demoSourceOf(recording))}` : 'Review not available',
    robots: ROBOTS,
  };
}

export default async function RunPage({ params, searchParams }: RunPageProps) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const recording = await loadRun(id);
  if (!recording) notFound();

  const demo = demoSourceOf(recording);
  const speed = firstValue(query.speed);

  return (
    <RunReplay
      recording={recording}
      title={titleOf(recording, demo)}
      source={sourceOf(recording, demo)}
      autoplaySpeed={speed === undefined ? null : clampReplaySpeed(speed)}
    />
  );
}

/** The code of a demo run, bundled or shared: the one kind of target whose source this server has. Never its answers. */
function demoSourceOf({ target }: RunRecording): DemoSourceBody | null {
  return target?.kind === 'demo' ? getDemoSource(target.slug) : null;
}

function titleOf(recording: RunRecording, demo: DemoSourceBody | null): string {
  return demo?.pr.title ?? recording.label;
}

function sourceOf({ target }: RunRecording, demo: DemoSourceBody | null): WorkspaceSource {
  if (demo !== null) return { kind: 'files', files: demo.files };
  return target === null || target.kind === 'demo' ? { kind: 'none' } : { kind: 'github', target };
}

function firstValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
