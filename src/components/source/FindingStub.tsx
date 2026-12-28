import FindingState from '@/components/review/FindingState';
import SeverityMark from '@/components/review/SeverityMark';
import { SEVERITY_LABELS } from '@/lib/categories';
import type { FindingView } from '@/lib/review-model';
import { cn } from '@/lib/utils';

/** A closed note: one line in the code's place that opens it. A plain link, so it also works without JavaScript. */
export default function FindingStub({
  view,
  withId = true,
  showMark = false,
  className,
}: {
  view: FindingView;
  /** Off where the note itself is in the page and holds the id. */
  withId?: boolean;
  /** For a finding without lines, whose mark has no place in the gutter of the code. */
  showMark?: boolean;
  className?: string;
}) {
  const { id, severity, issue } = view.finding;
  return (
    <a
      id={withId ? id : undefined}
      href={`#${id}`}
      data-select={id}
      data-finding-id={id}
      data-severity={severity}
      className={cn(
        'relative flex min-h-8 scroll-mt-24 items-center gap-2.5 border-y border-border bg-background pr-6 pl-[calc(var(--gutter)+2px)] text-sm text-foreground select-none max-md:min-h-11 pointer-coarse:min-h-11',
        '@max-[600px]/pane:pr-4 @max-[600px]/pane:pl-[calc(var(--gutter-mark)+4px)]',
        'transition-colors duration-(--dur-1) ease-out outline-offset-[-2px] hover:bg-surface-hover active:bg-surface-selected',
        className,
      )}
    >
      {showMark && <SeverityMark severity={severity} className="absolute left-[calc((var(--gutter-mark)-12px)/2)]" />}
      <span className="min-w-0 flex-1 truncate">
        <span className="sr-only">
          {SEVERITY_LABELS[severity] ?? severity} finding {id}:
        </span>{' '}
        {issue}
      </span>{' '}
      <FindingState view={view} className="whitespace-nowrap" />
    </a>
  );
}
