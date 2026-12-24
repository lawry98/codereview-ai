/**
 * /r/[id]: the share page of one run.
 *
 * `demo-<slug>` resolves to the bundled recording of a demo example, a 22-char share id to the sanitized run
 * `/api/review` stored (`getRun`); anything else, and expired runs, is a 404. The header and the final result (summary,
 * score, finding count, or the error) are rendered on the server, so the page is meaningful without JavaScript and to
 * curl; `RunReplay` then replays the run step by step in the browser at `?speed=` (clamped to 0.5..8). No key, no
 * credits. Never indexed: share links can point at private-repository runs.
 */
import { cache, type ReactNode } from 'react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { AlertCircle, FlaskConical } from 'lucide-react';

import RunReplay from '@/components/RunReplay';
import ScoreBadge from '@/components/ScoreBadge';
import { Badge } from '@/components/ui/badge';
import {
  BUNDLED_RECORDING_PREFIX,
  clampReplaySpeed,
  getConfig,
  getRun,
  getStore,
  type ProviderId,
  type RunEvent,
  type RunRecording,
} from '@/core';

// Stored runs come from the shared store at request time: never prerendered.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SIMULATED_NOTE = 'Produced by the deterministic Mock provider, not a real AI model.';

const ROBOTS: Metadata['robots'] = { index: false, follow: false };

const PROVIDER_NAMES: Record<ProviderId, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  mock: 'Mock provider',
};

// UTC, so the server-rendered text does not depend on the host's time zone.
const dateFormat = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'UTC',
});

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
    title: recording ? `Review run · ${recording.label}` : 'Run not found',
    robots: ROBOTS,
  };
}

export default async function RunPage({ params, searchParams }: RunPageProps) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const recording = await loadRun(id);
  if (!recording) notFound();

  const speed = clampReplaySpeed(firstValue(query.speed));
  const terminal = recording.events.at(-1);
  const bundled = recording.id.startsWith(BUNDLED_RECORDING_PREFIX);

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-8">
      <header className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline">{bundled ? 'Demo recording' : 'Shared run'}</Badge>
          {recording.simulated && (
            <Badge
              variant="outline"
              className="px-3 py-1 text-sm font-semibold bg-amber-500/15 text-amber-500 border-amber-500/40"
            >
              <FlaskConical aria-hidden />
              Simulated
            </Badge>
          )}
        </div>
        <div className="space-y-1">
          <p className="text-sm text-muted-foreground">Review run</p>
          <h1 className="break-all font-mono text-2xl font-bold sm:text-3xl">{recording.label}</h1>
        </div>
        {recording.simulated && (
          <p
            role="note"
            className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm font-medium text-amber-500"
          >
            {SIMULATED_NOTE}
          </p>
        )}
        <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-muted-foreground">
          <Meta term="Provider" value={PROVIDER_NAMES[recording.provider] ?? recording.provider} />
          <Meta term="Model" value={<span className="font-mono">{recording.model}</span>} />
          <Meta term={bundled ? 'Recorded' : 'Created'} value={<DateTime iso={recording.createdAt} />} />
          {recording.expiresAt && <Meta term="Link expires" value={<DateTime iso={recording.expiresAt} />} />}
        </dl>
      </header>

      {terminal && <FinalResult event={terminal} />}

      <RunReplay recording={recording} speed={speed} />
    </div>
  );
}

/** The run's outcome from its terminal event (the recording schema guarantees it is the last event). */
function FinalResult({ event }: { event: RunEvent }) {
  if (event.type === 'done') {
    return (
      <section
        aria-label="Final result"
        className="flex items-start gap-4 rounded-lg border border-border bg-card p-4 sm:p-5"
      >
        <ScoreBadge score={event.overallScore} size="md" />
        <div className="min-w-0 flex-1 space-y-1">
          <h2 className="text-base font-semibold">
            Final result: score {event.overallScore}/10, {pluralise(event.findingCount, 'finding')}
          </h2>
          <p className="whitespace-pre-line break-words text-sm text-muted-foreground">{event.summary}</p>
        </div>
      </section>
    );
  }
  if (event.type === 'error') {
    return (
      <section
        aria-label="Final result"
        className="flex items-start gap-3 rounded-lg border border-red-500/30 bg-red-500/10 p-4 text-sm"
      >
        <AlertCircle aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-red-500" />
        <div className="min-w-0 space-y-1">
          <h2 className="font-semibold text-red-500">This run ended with an error</h2>
          <p className="break-words text-muted-foreground">{event.message || 'Something went wrong.'}</p>
        </div>
      </section>
    );
  }
  return null;
}

function Meta({ term, value }: { term: string; value: ReactNode }) {
  return (
    <div className="flex gap-1.5">
      <dt>{term}:</dt>
      <dd className="text-foreground">{value}</dd>
    </div>
  );
}

function DateTime({ iso }: { iso: string }) {
  return <time dateTime={iso}>{dateFormat.format(new Date(iso))} UTC</time>;
}

function firstValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function pluralise(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}
