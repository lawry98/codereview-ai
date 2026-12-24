'use client';

import { useEffect, useId, useState } from 'react';
import { AlertCircle, ChevronDown, ChevronUp, PlayCircle, Zap } from 'lucide-react';
import { z } from 'zod';

import { DemoExampleSummarySchema, type DemoExampleSummary } from '@/core/demo/schema';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { CATEGORY_CONFIG } from '@/lib/categories';
import { DEMO_EXAMPLES_ENDPOINT } from '@/lib/run-protocol';
import { cn, getSeverityColor } from '@/lib/utils';
import { SUPPORTED_LANGUAGES } from '@/types';

/**
 * The demo examples gallery: one card per bundled example (a small pull request with planted bugs) with "Watch
 * recorded run" (a paced replay of its bundled recording: no key, no credits) and "Run live" (a real review of the
 * same pull request), plus a "Reveal planted bugs" disclosure showing the example's answer key.
 *
 * `useDemoExamples()` loads the summaries from `GET /api/demo/examples` and validates them; `DemoExamples` is
 * presentational, so the page decides what replaying or running an example does. Bundled recordings made without an
 * AI provider are Mock runs: their cards say "Simulated recording" so they are never mistaken for real AI results.
 * A recording of a multi-agent review (`recordingMode`) also gets a "Multi-agent" badge; the Simulated label is shown
 * either way. Example text comes from the catalog and is rendered as plain text.
 */

/** `GET DEMO_EXAMPLES_ENDPOINT`'s body. */
export const DemoExamplesResponseSchema = z.object({ examples: z.array(DemoExampleSummarySchema) });

export const DEMO_EXAMPLES_MESSAGES = {
  network: 'Could not reach the server to load the examples. Check your connection and try again.',
  unavailable: 'The demo examples could not be loaded. Please try again later.',
  invalid: 'The server sent an unexpected list of examples. Please try again later.',
  empty: 'No demo examples are available yet.',
  noRecording: 'No recorded run yet: try it live instead.',
} as const;

/** Tooltip of the "Multi-agent" badge of a recording made in multi-agent mode. */
export const MULTI_AGENT_RECORDING_TITLE =
  'Recorded as a multi-agent review: four specialists reviewed in parallel, then a verifier checked each finding.';

export interface DemoExamplesState {
  examples: DemoExampleSummary[];
  loading: boolean;
  /** Why the list could not be loaded, as a user-facing message; null when it loaded (or is loading). */
  error: string | null;
}

/** Loads and validates the bundled demo examples once on mount (aborted on unmount). */
export function useDemoExamples(): DemoExamplesState {
  const [state, setState] = useState<DemoExamplesState>({ examples: [], loading: true, error: null });

  useEffect(() => {
    const controller = new AbortController();
    void loadDemoExamples(controller.signal).then((result) => {
      if (!controller.signal.aborted) setState({ ...result, loading: false });
    });
    return () => controller.abort();
  }, []);

  return state;
}

async function loadDemoExamples(signal: AbortSignal): Promise<Omit<DemoExamplesState, 'loading'>> {
  let response: Response;
  try {
    response = await fetch(DEMO_EXAMPLES_ENDPOINT, { headers: { Accept: 'application/json' }, signal });
  } catch {
    return { examples: [], error: DEMO_EXAMPLES_MESSAGES.network };
  }
  if (!response.ok) return { examples: [], error: DEMO_EXAMPLES_MESSAGES.unavailable };

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    return { examples: [], error: DEMO_EXAMPLES_MESSAGES.invalid };
  }
  const parsed = DemoExamplesResponseSchema.safeParse(data);
  if (!parsed.success) return { examples: [], error: DEMO_EXAMPLES_MESSAGES.invalid };
  return { examples: parsed.data.examples, error: null };
}

export interface DemoExamplesProps {
  examples: readonly DemoExampleSummary[];
  loading?: boolean;
  error?: string | null;
  /** "Watch recorded run": only offered for examples with a `recordingId`. */
  onReplay: (example: DemoExampleSummary) => void;
  /** "Run live": a real review of the example's pull request. */
  onRunLive: (example: DemoExampleSummary) => void;
  /** Disables both actions on every card, e.g. while a run is starting. */
  disabled?: boolean;
  /** What a live run costs, shown under "Run live", e.g. "Uses 1 free run" or "Uses your API key". */
  liveActionHint: string;
}

const SKELETON_CARDS = 3;
const GRID_CLASSES = 'grid gap-4 md:grid-cols-2 xl:grid-cols-3';

export function DemoExamples({
  examples,
  loading = false,
  error = null,
  onReplay,
  onRunLive,
  disabled = false,
  liveActionHint,
}: DemoExamplesProps) {
  if (error) {
    return (
      <Alert variant="destructive">
        <AlertCircle aria-hidden />
        <AlertTitle>Could not load the demo examples</AlertTitle>
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    );
  }

  if (loading && examples.length === 0) {
    return (
      <div role="status" aria-busy="true" className={GRID_CLASSES}>
        <span className="sr-only">Loading demo examples…</span>
        {Array.from({ length: SKELETON_CARDS }, (_, index) => (
          <Card key={index} aria-hidden="true">
            <CardHeader>
              <Skeleton className="h-5 w-3/4" />
              <Skeleton className="h-4 w-full" />
            </CardHeader>
            <CardContent className="space-y-3">
              <Skeleton className="h-5 w-1/2" />
              <Skeleton className="h-9 w-full" />
            </CardContent>
          </Card>
        ))}
      </div>
    );
  }

  if (examples.length === 0) {
    return <p className="text-sm text-muted-foreground">{DEMO_EXAMPLES_MESSAGES.empty}</p>;
  }

  return (
    <ul role="list" aria-label="Demo examples" className={GRID_CLASSES}>
      {examples.map((example) => (
        <li key={example.slug} className="flex">
          <DemoExampleCard
            example={example}
            onReplay={onReplay}
            onRunLive={onRunLive}
            disabled={disabled}
            liveActionHint={liveActionHint}
          />
        </li>
      ))}
    </ul>
  );
}

export default DemoExamples;

interface DemoExampleCardProps extends Pick<DemoExamplesProps, 'onReplay' | 'onRunLive' | 'liveActionHint'> {
  example: DemoExampleSummary;
  disabled: boolean;
}

function DemoExampleCard({ example, onReplay, onRunLive, disabled, liveActionHint }: DemoExampleCardProps) {
  const [revealed, setRevealed] = useState(false);
  const id = useId();
  const replayNoteId = `${id}-replay-note`;
  const liveHintId = `${id}-live-hint`;
  const bugsId = `${id}-bugs`;
  const hasRecording = example.recordingId !== null;
  const multiAgentRecording = hasRecording && example.recordingMode === 'multi-agent';

  return (
    <Card className="w-full gap-4">
      <CardHeader>
        <CardTitle>
          <h3 className="text-base leading-snug">
            {example.title}
          </h3>
        </CardTitle>
        <CardDescription>{example.summary}</CardDescription>
      </CardHeader>

      <CardContent className="flex flex-1 flex-col gap-4">
        <div className="flex flex-wrap items-center gap-1.5">
          {example.languages.map((language) => (
            <Badge key={language} variant="outline">
              {languageLabel(language)}
            </Badge>
          ))}
          {example.categories.map((category) => (
            <Badge key={category} variant="secondary">
              {CATEGORY_CONFIG[category].label}
            </Badge>
          ))}
          <span className="ml-auto text-xs font-medium text-muted-foreground">
            {plantedBugsLabel(example.bugCount)}
          </span>
        </div>

        {/* Wraps instead of using fixed columns: a flex item never shrinks below its content, so the two actions sit
            side by side only when both buttons fit, at any card width (the gallery has one to three columns). */}
        <div className="mt-auto flex flex-wrap gap-3">
          <div className="flex grow basis-48 flex-col gap-1.5">
            <Button
              type="button"
              variant="outline"
              disabled={disabled || !hasRecording}
              aria-describedby={replayNoteId}
              onClick={() => onReplay(example)}
            >
              <PlayCircle aria-hidden />
              Watch recorded run
            </Button>
            <div id={replayNoteId} className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              {!hasRecording ? (
                <span>{DEMO_EXAMPLES_MESSAGES.noRecording}</span>
              ) : example.recordingSimulated ? (
                <Badge
                  variant="outline"
                  className="border-amber-500/20 bg-amber-500/10 text-amber-500"
                  title="Recorded with the deterministic Mock provider, not a real AI model. Illustrative only."
                >
                  Simulated recording
                </Badge>
              ) : (
                <span>No key or credits needed</span>
              )}
              {/* The space keeps the two labels apart in the button's accessible description. */}
              {multiAgentRecording && (
                <>
                  {' '}
                  <Badge variant="outline" title={MULTI_AGENT_RECORDING_TITLE}>
                    Multi-agent
                  </Badge>
                </>
              )}
            </div>
          </div>
          <div className="flex grow basis-48 flex-col gap-1.5">
            <Button type="button" disabled={disabled} aria-describedby={liveHintId} onClick={() => onRunLive(example)}>
              <Zap aria-hidden />
              Run live
            </Button>
            <p id={liveHintId} className="text-xs text-muted-foreground">
              {liveActionHint}
            </p>
          </div>
        </div>
      </CardContent>

      <CardFooter className="flex-col items-stretch gap-3 border-t [.border-t]:pt-4">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="self-start"
          aria-expanded={revealed}
          aria-controls={bugsId}
          onClick={() => setRevealed((open) => !open)}
        >
          {revealed ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
          {revealed ? 'Hide planted bugs' : 'Reveal planted bugs'}
        </Button>
        <div id={bugsId} hidden={!revealed}>
          {revealed && <PlantedBugList bugs={example.bugs} />}
        </div>
      </CardFooter>
    </Card>
  );
}

type PlantedBugSummary = DemoExampleSummary['bugs'][number];

function PlantedBugList({ bugs }: { bugs: readonly PlantedBugSummary[] }) {
  if (bugs.length === 0) {
    return <p className="text-sm text-muted-foreground">This example has no planted bugs.</p>;
  }
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">
        The answer key: what a thorough review of this pull request should catch.
      </p>
      <ol className="space-y-3">
        {bugs.map((bug) => (
          <li key={bug.id} className="space-y-1.5 rounded-md border bg-muted/30 p-3 text-sm">
            <p className="font-medium">{bug.title}</p>
            <div className="flex flex-wrap items-center gap-1.5">
              <code className="break-all rounded bg-muted px-1.5 py-0.5 font-mono text-xs">{bugLocation(bug)}</code>
              <Badge variant="secondary">{CATEGORY_CONFIG[bug.category].label}</Badge>
              <Badge variant="outline" className={cn('capitalize', getSeverityColor(bug.severity))}>
                {bug.severity}
              </Badge>
            </div>
            <p className="text-muted-foreground">{bug.explanation}</p>
          </li>
        ))}
      </ol>
    </div>
  );
}

function languageLabel(language: DemoExampleSummary['languages'][number]): string {
  return SUPPORTED_LANGUAGES.find((option) => option.value === language)?.label ?? language;
}

function plantedBugsLabel(count: number): string {
  return `${count} planted ${count === 1 ? 'bug' : 'bugs'}`;
}

/** `file:startLine-endLine` (1-based, inclusive). */
function bugLocation(bug: Pick<PlantedBugSummary, 'file' | 'startLine' | 'endLine'>): string {
  return `${bug.file}:${bug.startLine}-${bug.endLine}`;
}
