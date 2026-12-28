'use client';

import { useId, useMemo, useState, type CSSProperties } from 'react';
import { ChevronRight } from 'lucide-react';

import AnswerKey, { answerMarks } from '@/components/launch/AnswerKey';
import ExampleActions, { type ExampleActionsProps } from '@/components/launch/ExampleActions';
import { exampleName } from '@/components/launch/use-demo-examples';
import SourcePane from '@/components/source/SourcePane';
import type { UseDemoSource } from '@/components/source/use-demo-source';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { WorkspaceSource } from '@/components/workspace/ReviewWorkspace';
import type { DemoExampleSummary } from '@/core/demo/schema';
import { cn } from '@/lib/utils';

export interface ExampleViewProps {
  example: DemoExampleSummary;
  source: UseDemoSource;
  /** Everything `ExampleActions` needs besides the example. */
  actions: Omit<ExampleActionsProps, 'example' | 'className'>;
}

/**
 * The selected example beside the list: what the pull request does, how to watch or run its review, and its diff. The
 * diff stays where it is when a review starts, and the list beside it becomes the list of findings.
 *
 * Give it a `key` per example, so an answer key that was revealed closes with its example.
 */
export default function ExamplePane({ example, source, actions }: ExampleViewProps) {
  const [revealed, setRevealed] = useState(false);
  const titleId = useId();
  const body = loadedBody(example, source);

  return (
    <section aria-labelledby={titleId}>
      <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4 pt-[22px] pr-6 pb-[18px] pl-(--gutter)">
        <div className="min-w-60 flex-1 basis-72">
          <h2 id={titleId} className="text-lg font-semibold tracking-[-0.005em] text-balance">
            {body === null && source.status !== 'error' ? (
              <>
                <span className="sr-only">{exampleName(example)}</span>
                <Skeleton className="my-1 h-4 w-56" />
              </>
            ) : (
              (body?.pr.title ?? exampleName(example))
            )}
          </h2>
          <p className="mt-1 max-w-[62ch] text-base text-foreground-soft">{example.summary}</p>
        </div>
        <ExampleActions {...actions} example={example} className="max-w-96" />
      </div>
      <div className="sticky top-(--header-h) z-(--z-sticky) flex h-(--panebar-h) items-center border-y border-border bg-surface-code pr-6 pl-(--gutter) text-sm">
        <PlantedBugs example={example} revealed={revealed} onToggle={() => setRevealed(!revealed)} />
      </div>
      {revealed && <AnswerKey bugs={example.bugs} sourceBelow={body !== null} />}
      <ExampleSource example={example} source={source} revealed={revealed} />
    </section>
  );
}

/** The same on a phone, inside the example's row. The diff opens on request: it is long, and the actions come first. */
export function ExampleDetails({ example, source, actions }: ExampleViewProps) {
  const [revealed, setRevealed] = useState(false);
  const [reading, setReading] = useState(false);
  const diffId = useId();

  return (
    <>
      <div className="px-4 pb-3">
        <p className="mb-3 text-base text-foreground-soft">{example.summary}</p>
        <ExampleActions {...actions} example={example} />
        <div className="mt-3 text-sm">
          <PlantedBugs example={example} revealed={revealed} onToggle={() => setRevealed(!revealed)} />
        </div>
      </div>
      {revealed && (
        <div className="border-t border-border">
          <AnswerKey bugs={example.bugs} sourceBelow={reading && loadedBody(example, source) !== null} />
        </div>
      )}
      <div className="px-2 pb-1">
        <Button
          type="button"
          variant="quiet"
          size="sm"
          aria-expanded={reading}
          aria-controls={diffId}
          onClick={() => setReading(!reading)}
        >
          <ChevronRight aria-hidden className={cn('text-muted-foreground', reading && 'rotate-90')} />
          {reading ? 'Hide the diff' : 'Read the diff'}
        </Button>
      </div>
      {/* No bar sticks above the diff here, so its file headers stick right below the page header. */}
      <div id={diffId} hidden={!reading} style={{ '--source-bar-h': '0px' } as CSSProperties}>
        {reading && <ExampleSource example={example} source={source} revealed={revealed} />}
      </div>
    </>
  );
}

function PlantedBugs({
  example,
  revealed,
  onToggle,
}: {
  example: DemoExampleSummary;
  revealed: boolean;
  onToggle: () => void;
}) {
  const count = example.bugCount;
  if (count === 0) return <p className="text-muted-foreground">This example has no planted bugs.</p>;
  return (
    <p className="text-muted-foreground">
      {count === 1 ? '1 bug is' : `${count} bugs are`} planted in this change.{' '}
      {!revealed && `Can you find ${count === 1 ? 'it' : 'them'}? `}
      <Button type="button" variant="link" aria-expanded={revealed} onClick={onToggle} className="touch-target">
        {revealed ? 'Hide planted bugs' : 'Reveal planted bugs'}
      </Button>
    </p>
  );
}

const NO_FINDINGS: never[] = [];

/** The diff, with the planted bugs bracketed once they are revealed. */
function ExampleSource({
  example,
  source,
  revealed,
}: {
  example: DemoExampleSummary;
  source: UseDemoSource;
  revealed: boolean;
}) {
  const files = loadedBody(example, source)?.files ?? null;
  const view = useMemo<WorkspaceSource>(
    () => (files === null ? { kind: 'files-loading' } : { kind: 'files', files }),
    [files],
  );
  const marks = useMemo(() => (revealed ? answerMarks(example.bugs) : []), [revealed, example.bugs]);

  if (files === null && source.status === 'error') {
    return (
      <div className="py-4 pr-6 pl-(--gutter) text-sm max-md:px-4">
        <p role="alert" className="text-destructive">
          The diff could not be loaded.
        </p>
        <Button type="button" variant="outline" size="sm" onClick={source.retry} className="mt-2">
          Try again
        </Button>
      </div>
    );
  }
  return <SourcePane source={view} findings={NO_FINDINGS} marks={marks} order="path" />;
}

/** The files of this example, never those of the one shown before it. */
function loadedBody(example: DemoExampleSummary, source: UseDemoSource) {
  return source.body?.slug === example.slug ? source.body : null;
}
