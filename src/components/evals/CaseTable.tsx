'use client';

import { Fragment, useId, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';

import { caseOutcome, formatSeconds, formatUsd } from '@/components/evals/eval-format';
import { ScrollTable } from '@/components/evals/parts';
import SeverityLabel from '@/components/review/SeverityLabel';
import { Button } from '@/components/ui/button';
import type { EvalCaseResult, EvalExpectedBug, EvalFinding } from '@/core/evals/schema';
import { categoryLabel } from '@/lib/categories';
import { formatLocation, formatNumber, formatUsage, pluralise } from '@/lib/format';
import { cn } from '@/lib/utils';

const COLUMNS = ['Result', 'Languages', 'Planted', 'Found', 'Missed', 'False positives', 'Neutral', 'Latency', 'Cost'];
const FIRST_NUMBER = COLUMNS.indexOf('Planted');

type Filter = 'all' | 'missed' | 'false-positives' | 'clean' | 'unfinished';

const FILTERS: readonly { value: Filter; label: string; matches: (result: EvalCaseResult) => boolean }[] = [
  { value: 'all', label: 'All', matches: () => true },
  { value: 'missed', label: 'Missed a bug', matches: (result) => result.status === 'done' && result.fn > 0 },
  { value: 'false-positives', label: 'False positives', matches: (result) => result.fp > 0 },
  { value: 'clean', label: 'Clean cases', matches: (result) => result.clean },
  { value: 'unfinished', label: 'Failed or not run', matches: (result) => result.status !== 'done' },
];

/**
 * Every case of a run, with what was planted in it and what the reviewer said. Any row opens to the bugs and findings
 * themselves, so a reader can check a number instead of believing it. Finding text comes from a model: plain text only.
 */
export default function CaseTable({
  cases,
  label,
  languageLabels,
}: {
  cases: readonly EvalCaseResult[];
  label: string;
  /** Names by language id. The page passes them: their list lives beside a schema, which the browser has no use for. */
  languageLabels: Readonly<Record<string, string>>;
}) {
  const [filter, setFilter] = useState<Filter>('all');
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const idPrefix = useId();
  const options = FILTERS.map((option) => ({ ...option, count: cases.filter(option.matches).length }));
  const shown = cases.filter(options.find((option) => option.value === filter)?.matches ?? (() => true));

  const toggle = (id: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    // The arrows of the rows stand in the gutter, like those of files.
    <div className="space-y-2 lg:-ml-6">
      <div role="group" aria-label="Show cases" className="-ml-2 flex flex-wrap gap-1 lg:ml-4">
        {options.map(({ value, label: name, count }) => (
          <Button
            key={value}
            type="button"
            variant="quiet"
            size="sm"
            aria-pressed={filter === value}
            disabled={count === 0}
            onClick={() => setFilter(value)}
            // Pressed looks as it does for the severity figures of a review.
            className="font-normal text-muted-foreground aria-pressed:rounded-b-none aria-pressed:bg-surface-selected aria-pressed:text-foreground aria-pressed:shadow-[inset_0_-2px_0_var(--foreground)]"
          >
            {name} {count}
          </Button>
        ))}
      </div>
      <ScrollTable label={label} hint={`Scroll sideways for all ${COLUMNS.length + 1} columns`} minWidth="wide">
        <table className="w-full min-w-[56rem] text-left text-sm">
          <caption className="sr-only">Per-case results</caption>
          <thead className="text-muted-foreground">
            <tr>
              <th scope="col" className="sticky left-0 z-1 bg-surface-code py-2 pr-4 pl-6 font-normal">
                Case
              </th>
              {COLUMNS.map((column, index) => (
                <th
                  key={column}
                  scope="col"
                  className={cn('px-2.5 py-2 font-normal whitespace-nowrap last:pr-0', index >= FIRST_NUMBER && 'text-right', index === 0 && 'min-w-26')}
                >
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((result) => {
              const expanded = open.has(result.id);
              const detailsId = `${idPrefix}-${result.id}`;
              const ran = result.status !== 'skipped';
              return (
                <Fragment key={result.id}>
                  <tr
                    className={cn('group/row border-t border-border align-top hover:bg-background', expanded && 'bg-background')}
                    data-testid={`eval-case-${result.id}`}
                  >
                    <th
                      scope="row"
                      className={cn(
                        'sticky left-0 z-1 py-1.5 pr-4 font-normal group-hover/row:bg-background',
                        expanded ? 'bg-background' : 'bg-surface-code',
                      )}
                    >
                      <button
                        type="button"
                        aria-expanded={expanded}
                        aria-controls={expanded ? detailsId : undefined}
                        onClick={() => toggle(result.id)}
                        className="touch-target relative flex items-start gap-1 rounded-sm text-left outline-offset-[-1px]"
                      >
                        <ChevronRight
                          aria-hidden
                          className={cn(
                            'ml-1 size-4 shrink-0 text-muted-foreground group-hover/row:text-foreground',
                            expanded && 'rotate-90',
                          )}
                        />
                        <span className="max-md:max-w-32 md:whitespace-nowrap">
                          <span className="font-mono text-xs max-md:[overflow-wrap:anywhere]">{result.id}</span>
                          {result.clean && <span className="ml-1.5 text-muted-foreground">(clean)</span>}
                        </span>
                      </button>
                    </th>
                    <Cell strong={result.status !== 'done' || result.fn > 0 || (result.clean && result.fp > 0)}>{caseOutcome(result)}</Cell>
                    <Cell>{result.languages.map((language) => languageLabels[language] ?? language).join(', ')}</Cell>
                    <Count value={result.expected.length} />
                    <Count value={ran ? result.tp : null} />
                    <Count value={ran ? result.fn : null} strong />
                    <Count value={ran ? result.fp : null} strong />
                    <Count value={ran ? result.neutral.length : null} />
                    <Cell number>{result.latencyMs === null ? '-' : formatSeconds(result.latencyMs)}</Cell>
                    <Cell number>{ran ? formatUsd(result.costUsd) : '-'}</Cell>
                  </tr>
                  {expanded && (
                    <tr className="bg-background">
                      <td id={detailsId} colSpan={COLUMNS.length + 1} className="p-0">
                        {/* As wide as the frame, not the table, so it can be read without scrolling sideways. */}
                        <div className="sticky left-0 w-[100cqw] max-w-[60rem] px-6 pt-1 pb-4 max-md:px-5">
                          <CaseDetails result={result} />
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </ScrollTable>
      <p role="status" className="sr-only">
        {filter === 'all' ? '' : `${pluralise(shown.length, 'case')} shown`}
      </p>
    </div>
  );
}

function Cell({ number = false, strong = false, children }: { number?: boolean; strong?: boolean; children: ReactNode }) {
  return (
    <td className={cn('px-2.5 py-1.5 last:pr-0', number && 'text-right whitespace-nowrap', strong && 'font-medium')}>{children}</td>
  );
}

/** A zero is quiet; `strong` counts are what a reader looks for. */
function Count({ value, strong = false }: { value: number | null; strong?: boolean }) {
  return (
    <td className={cn('px-2.5 py-1.5 text-right', value ? strong && 'font-semibold' : 'text-muted-foreground')}>
      {value === null ? '-' : formatNumber(value)}
    </td>
  );
}

/** What was planted, what was said about it, and what the review took. */
function CaseDetails({ result }: { result: EvalCaseResult }) {
  const finding = (id: string) => result.findings.find((candidate) => candidate.id === id);
  const listed = (ids: readonly string[]) => ids.flatMap((id) => finding(id) ?? []);
  const falsePositives = listed(result.falsePositives);
  const neutral = listed(result.neutral);
  const ran = result.status !== 'skipped';
  const { verification } = result;

  return (
    <div className="space-y-3 text-sm">
      {result.expected.length > 0 ? (
        <Group title="Planted bugs">
          {result.expected.map((bug) => {
            const match = result.matches.find((candidate) => candidate.bugId === bug.id);
            const found = match === undefined ? undefined : finding(match.findingId);
            return (
              <li key={bug.id} className="grid grid-cols-[4rem_minmax(0,1fr)] gap-x-2 py-1">
                <span className="font-semibold">{!ran ? 'Not run' : found ? 'Found' : 'Missed'}</span>
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {bug.title}
                  <Facts item={bug} file={bug.file} line={bug.startLine} endLine={bug.endLine} />
                  {found && <Quote finding={found} />}
                </span>
              </li>
            );
          })}
        </Group>
      ) : (
        <p className="text-muted-foreground">Nothing is planted here: any finding counts as a false positive.</p>
      )}
      {falsePositives.length > 0 && (
        <Group title="False positives">
          {falsePositives.map((item) => (
            <li key={item.id} className="py-1">
              <Quote finding={item} />
            </li>
          ))}
        </Group>
      )}
      {neutral.length > 0 && (
        <Group title="Neutral findings">
          {neutral.map((item) => (
            <li key={item.id} className="py-1">
              <Quote finding={item} />
            </li>
          ))}
        </Group>
      )}
      {verification && (
        <p className="text-muted-foreground">
          Verifier:{' '}
          {[
            `${pluralise(verification.reported, 'finding')} reported`,
            verification.merged > 0 && `${verification.merged} merged`,
            verification.dropped > 0 && `${verification.dropped} dropped`,
          ]
            .filter(Boolean)
            .join(', ')}
          . Before it: {verification.before.tp} found, {verification.before.fn} missed,{' '}
          {pluralise(verification.before.fp, 'false positive')}.
        </p>
      )}
      {ran && (
        <p className="text-muted-foreground">
          {[
            result.steps !== null && pluralise(result.steps, 'step'),
            result.usage !== null && `tokens ${formatUsage(result.usage)}`,
            result.model !== null && `model ${result.model}`,
          ]
            .filter(Boolean)
            .join(', ')}
        </p>
      )}
    </div>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <p className="font-medium text-muted-foreground">{title}</p>
      <ul className="max-w-[84ch]">{children}</ul>
    </div>
  );
}

/** What the reviewer wrote, in its own words. */
function Quote({ finding }: { finding: EvalFinding }) {
  return (
    <span className="block text-foreground-soft [overflow-wrap:anywhere]">
      <span className="text-muted-foreground">Reported as {finding.id}: </span>
      {finding.issue}
      <Facts item={finding} file={finding.file} line={finding.line} endLine={finding.endLine} />
    </span>
  );
}

function Facts({
  item,
  file,
  line,
  endLine,
}: {
  item: EvalExpectedBug | EvalFinding;
  file: string | null;
  line: number | null;
  endLine: number | null;
}) {
  return (
    <span className="flex flex-wrap gap-x-3 text-muted-foreground">
      <SeverityLabel severity={item.severity} />
      <span>{categoryLabel(item.category)}</span>
      <code className="font-mono text-[0.94em]">{file === null ? 'no file' : formatLocation(file, line, endLine)}</code>
    </span>
  );
}
