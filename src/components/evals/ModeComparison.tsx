/**
 * One model's single-agent and multi-agent runs side by side, with every rate's raw counts under it. The difference is
 * only shown when the two runs compare directly: same suite, same matching rule, both complete.
 */
import type { ReactNode } from 'react';

import {
  countDifference,
  formatLatency,
  formatRate,
  formatUsd,
  latencyDifference,
  rateDifference,
  usdDifference,
} from '@/components/evals/eval-format';
import { Meter, Note } from '@/components/evals/parts';
import type { PublishedEvalResults } from '@/core/evals/schema';
import { formatDate, pluralise, PROVIDER_NAMES } from '@/lib/format';

export const MODE_LABELS = { 'single-agent': 'Single-agent', 'multi-agent': 'Multi-agent' } as const;

interface Row {
  label: string;
  /** The metric in plain words. */
  meaning: string;
  values: [ReactNode, ReactNode];
  difference: string;
}

export default function ModeComparison({
  single,
  multi,
}: {
  single: PublishedEvalResults;
  multi: PublishedEvalResults;
}) {
  const provider = PROVIDER_NAMES[single.config.provider] ?? single.config.provider;
  const { model } = single.config;
  const columns = [single, multi];
  const suiteDiffers = single.suite.digest !== multi.suite.digest;
  const ruleDiffers =
    single.matching.version !== multi.matching.version || single.matching.lineTolerance !== multi.matching.lineTolerance;
  const partial = columns.some((result) => !result.complete);
  const comparable = !suiteDiffers && !ruleDiffers && !partial;
  const [a, b] = [single.totals, multi.totals];

  const rows: Row[] = [
    {
      label: 'Precision',
      meaning: 'Of the findings it reported, the share that named a planted bug',
      values: [precision(a), precision(b)],
      difference: rateDifference(a.precision, b.precision),
    },
    {
      label: 'Recall',
      meaning: 'Of the planted bugs, the share it found',
      values: [recall(a), recall(b)],
      difference: rateDifference(a.recall, b.recall),
    },
    {
      label: 'F1',
      meaning: 'Precision and recall in one number',
      values: [formatRate(a.f1), formatRate(b.f1)],
      difference: rateDifference(a.f1, b.f1),
    },
    {
      label: 'Clean cases with false positives',
      meaning: 'Correct changes that still got a finding',
      values: [cleanCases(a.clean), cleanCases(b.clean)],
      difference:
        a.clean.cases === 0 || b.clean.cases === 0
          ? 'n/a'
          : countDifference(a.clean.withFalsePositives, b.clean.withFalsePositives),
    },
    {
      label: 'Cost per review',
      meaning: 'Model tokens at the listed prices',
      values: [formatUsd(a.costPerReviewUsd), formatUsd(b.costPerReviewUsd)],
      difference: usdDifference(a.costPerReviewUsd, b.costPerReviewUsd),
    },
    {
      label: 'Latency p50 / p95',
      meaning: 'Half of the reviews were faster than the first time, nearly all faster than the second',
      values: [formatLatency(a.latencyMs), formatLatency(b.latencyMs)],
      difference: latencyDifference(a.latencyMs, b.latencyMs),
    },
  ];

  return (
    <article
      data-testid="eval-comparison"
      aria-label={`${provider} ${model}: single-agent and multi-agent`}
      className="space-y-4"
    >
      <div className="space-y-1.5">
        <h3 className="text-md font-semibold">
          {provider} <span className="font-mono text-[0.96em]">{model}</span>: single-agent and multi-agent
        </h3>
        <p className="max-w-[74ch] text-sm text-muted-foreground">
          The same model on the same benchmark, reviewed by one agent and by specialists followed by a verifier. Each
          column is one published run, so small differences can be chance.
        </p>
      </div>
      {suiteDiffers && (
        <Note>These two runs reviewed different versions of the suite, so their numbers do not compare directly.</Note>
      )}
      {ruleDiffers && (
        <Note>These two runs were scored under different matching rules, so their numbers do not compare directly.</Note>
      )}
      {partial && (
        <Note>
          A partial run covers only the cases that ran before it stopped, so its numbers do not compare directly with the
          other column.
        </Note>
      )}

      {/* Narrow (the document, not the screen): each metric is a line of its own with the values below it, so no column is cut off. The roles keep it
          a table for screen readers there, because `display: grid` drops them. */}
      <table role="table" className="block w-full text-left @2xl:table">
        <caption className="sr-only">
          Single-agent and multi-agent results for {provider} {model}
        </caption>
        <thead role="rowgroup" className="block text-sm text-muted-foreground @2xl:table-header-group">
          <tr role="row" className={rowClasses(comparable, '@max-2xl:pb-2')}>
            <th role="columnheader" scope="col" className="pr-6 pb-2 align-bottom font-normal @max-2xl:sr-only">
              Metric
            </th>
            {columns.map((result) => (
              <th key={result.id} role="columnheader" scope="col" className="w-44 pr-6 align-bottom font-normal @max-2xl:w-auto @max-2xl:pr-0 @2xl:pb-2">
                <span className="font-semibold text-foreground">
                  {MODE_LABELS[result.config.mode]}
                  {!result.complete && ' (partial)'}
                </span>
                <time dateTime={result.createdAt} className="block text-xs">
                  {formatDate(result.createdAt)}
                </time>
              </th>
            ))}
            {comparable && (
              <th role="columnheader" scope="col" className="w-36 align-bottom font-normal @max-2xl:w-auto @2xl:pb-2">
                Difference
              </th>
            )}
          </tr>
        </thead>
        <tbody role="rowgroup" className="block @2xl:table-row-group">
          {rows.map((row) => (
            <tr key={row.label} role="row" className={rowClasses(comparable, 'border-t border-border @max-2xl:py-2.5')}>
              <th role="rowheader" scope="row" className="pr-6 align-top font-medium @max-2xl:col-span-full @2xl:py-2.5">
                {row.label}
                <span className="block max-w-[62ch] text-sm font-normal text-muted-foreground">{row.meaning}</span>
              </th>
              {row.values.map((value, column) => (
                <td key={column} role="cell" className="pr-6 align-top font-semibold @max-2xl:pr-0 @2xl:py-2.5">
                  {value}
                </td>
              ))}
              {comparable && (
                <td role="cell" className="align-top text-foreground-soft @2xl:py-2.5">
                  {row.difference}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </article>
  );
}

function rowClasses(comparable: boolean, extra: string): string {
  const columns = comparable ? '@max-2xl:grid-cols-3' : '@max-2xl:grid-cols-2';
  return `@max-2xl:grid @max-2xl:gap-x-3 @max-2xl:gap-y-1.5 ${columns} ${extra}`;
}

type Totals = PublishedEvalResults['totals'];

function precision({ precision, tp, fp }: Totals): ReactNode {
  return <Rate rate={precision} value={tp} of={tp + fp} unit="finding" />;
}

function recall({ recall, tp, fn }: Totals): ReactNode {
  return <Rate rate={recall} value={tp} of={tp + fn} unit="bug" />;
}

/** `0.854`, what it was counted from, and the same as a bar. */
function Rate({ rate, value, of, unit }: { rate: number | null; value: number; of: number; unit: string }) {
  return (
    <>
      {formatRate(rate)}
      {of > 0 && (
        <>
          {' '}
          <span className="block text-sm font-normal text-muted-foreground">
            {value} of {pluralise(of, unit)}
          </span>
          <Meter value={value} of={of} className="mt-1.5 max-w-36" />
        </>
      )}
    </>
  );
}

function cleanCases(clean: Totals['clean']): string {
  return clean.cases === 0 ? 'no clean case ran' : `${clean.withFalsePositives} of ${clean.cases}`;
}
