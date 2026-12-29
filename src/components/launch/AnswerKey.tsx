import SeverityLabel from '@/components/review/SeverityLabel';
import SeverityMark from '@/components/review/SeverityMark';
import { Button } from '@/components/ui/button';
import { categoryLabel } from '@/lib/categories';
import { formatLines } from '@/lib/format';
import type { PlantedBug } from '@/lib/planted-bugs';

/** Scrolls to the first marked line of a bug: the source pane puts the mark's id on it. */
function showLines(id: string) {
  document.querySelector(`[data-finding-start~="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'start' });
}

/**
 * What a thorough review of an example should catch, in the gutter of the source it belongs to. Rendered only once the
 * visitor asks for it: until then nothing on the page gives a bug away, except how many there are.
 */
export default function AnswerKey({
  bugs,
  sourceBelow,
}: {
  bugs: readonly PlantedBug[];
  /** The code is on the page, so the lines are links to it. */
  sourceBelow: boolean;
}) {
  return (
    <ol aria-label="Planted bugs" className="animate-disclose border-b border-border bg-background py-1">
      {bugs.map((bug) => {
        const lines = formatLines(bug.startLine, bug.endLine).toLowerCase();
        return (
          <li
            key={bug.id}
            className="grid grid-cols-[var(--gutter-mark)_var(--gutter-num)_minmax(0,1fr)] py-2 pr-(--pane-end)"
          >
            <SeverityMark severity={bug.severity} className="mt-[5px] ml-1.5 max-md:ml-[3px]" />
            <span aria-hidden className="pr-1.5 text-right font-mono text-xs leading-(--lh-base) text-line-number">
              {bug.startLine}
            </span>
            <div className="max-w-[74ch] pl-[calc(var(--gutter-sign)+2px)]">
              <p className="text-base font-medium">{bug.title}</p>
              <p className="flex flex-wrap gap-x-3 text-sm text-muted-foreground">
                <SeverityLabel severity={bug.severity} />
                <span>{categoryLabel(bug.category)}</span>
                <span>
                  <code className="font-mono text-code [overflow-wrap:anywhere]">
                    {/* A long path breaks before the file's name, not inside it. */}
                    {bug.file.slice(0, bug.file.lastIndexOf('/') + 1)}
                    <wbr />
                    {bug.file.slice(bug.file.lastIndexOf('/') + 1)}
                  </code>,{' '}
                  {sourceBelow ? (
                    <Button type="button" variant="link" size="sm" onClick={() => showLines(bug.id)}>
                      {lines}
                    </Button>
                  ) : (
                    lines
                  )}
                </span>
              </p>
              <p className="mt-1 text-base text-foreground-soft">{bug.explanation}</p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
