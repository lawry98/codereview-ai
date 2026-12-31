/**
 * One published run: what it found and missed, what it cost, how it was measured, and every case. The outcome comes
 * first with its denominators, and misses and false alarms stand level with catches.
 */
import type { ReactNode } from 'react';

import CaseTable from '@/components/evals/CaseTable';
import {
  formatBudget,
  formatLatency,
  formatPrice,
  formatRate,
  formatSeconds,
  formatUsd,
  rateDifference,
} from '@/components/evals/eval-format';
import { MODE_LABELS } from '@/components/evals/ModeComparison';
import { GUTTER_SUMMARY, Meter, Note } from '@/components/evals/parts';
import { Button } from '@/components/ui/button';
import { Disclosure } from '@/components/ui/disclosure';
import { LINE_TOLERANCE, MATCHING_RULE_VERSION } from '@/core/evals/rules';
import type { EvalGroupRecall, EvalVerificationTotals, PublishedEvalResults } from '@/core/evals/schema';
import { FINDING_CATEGORIES, SEVERITIES } from '@/core/review/schema';
import { CATEGORY_CONFIG, SEVERITY_LABELS } from '@/lib/categories';
import { capitalise, formatDate, formatNumber, pluralise, PROVIDER_NAMES } from '@/lib/format';
import { cn } from '@/lib/utils';
import { SUPPORTED_LANGUAGES } from '@/types';

const LANGUAGE_LABELS = Object.fromEntries(SUPPORTED_LANGUAGES.map(({ value, label }) => [value, label]));

const RESULTS_URL = 'https://github.com/lawry98/codereview-ai/blob/HEAD/evals/results';

export default function ResultRun({ result, suiteDigest }: { result: PublishedEvalResults; suiteDigest: string }) {
  const { totals, config } = result;
  const provider = PROVIDER_NAMES[config.provider] ?? config.provider;
  const suiteChanged = result.suite.digest !== suiteDigest;
  const ruleChanged =
    result.matching.version !== MATCHING_RULE_VERSION || result.matching.lineTolerance !== LINE_TOLERANCE;
  const planted = totals.tp + totals.fn;
  const scored = totals.tp + totals.fp;
  const { clean } = totals;

  return (
    <article
      data-testid="eval-result"
      aria-label={`${provider} ${config.model} (${config.mode})`}
      className="space-y-6 border-t border-border pt-6"
    >
      <header className="space-y-2.5">
        <h3 className="text-md font-semibold">
          {provider} <span className="font-mono text-[0.96em]">{config.model}</span>
          <span className="font-normal text-muted-foreground">, {MODE_LABELS[config.mode]}</span>
        </h3>
        <dl className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted-foreground">
          <Meta term="Run">
            <time dateTime={result.createdAt}>{formatDate(result.createdAt)}</time>
          </Meta>
          <Meta term="Commit">
            {result.commit ? <span className="font-mono text-[0.94em]">{result.commit.slice(0, 7)}</span> : 'unknown'}
          </Meta>
          <Meta term="Results file">
            <Button asChild variant="link" size="sm">
              <a href={`${RESULTS_URL}/${result.id}.json`} target="_blank" rel="noopener noreferrer">
                <span className="font-mono text-[0.94em] whitespace-normal [overflow-wrap:anywhere]">{result.id}.json</span>
                <span className="sr-only"> on GitHub, in a new tab</span>
              </a>
            </Button>
          </Meta>
        </dl>
        {!result.complete && (
          <p className="text-sm font-semibold" data-testid="eval-partial">
            Partial: {totals.casesRun} of {result.cases.length} cases
            {result.stoppedReason ? `, stopped: ${result.stoppedReason}` : ''}
          </p>
        )}
        {suiteChanged && (
          <Note>
            Suite changed since this run: the benchmark cases are no longer the ones this run reviewed, so its numbers
            describe an older version of the suite.
          </Note>
        )}
        {ruleChanged && (
          <Note>
            Scored under matching rule version {result.matching.version} (±{result.matching.lineTolerance} lines); the
            current rule is version {MATCHING_RULE_VERSION} (±{LINE_TOLERANCE} lines).
          </Note>
        )}
      </header>

      <ul aria-label="Outcome" className="grid gap-x-8 gap-y-5 md:grid-cols-3">
        <Outcome
          label="Planted bugs found"
          value={totals.tp}
          of={planted}
          none="No planted bugs in the cases that ran."
          rest={`${formatNumber(totals.fn)} missed`}
        />
        <Outcome
          label="Correct findings"
          value={totals.tp}
          of={scored}
          none="No findings to score."
          rest={`${pluralise(totals.fp, 'false positive')}${totals.neutral > 0 ? `, ${totals.neutral} neutral` : ''}`}
        />
        <Outcome
          label="Clean cases left alone"
          value={clean.cases - clean.withFalsePositives}
          of={clean.cases}
          none="No clean case ran."
          rest={`${clean.withFalsePositives} of ${clean.cases} clean cases flagged`}
        />
      </ul>

      <dl className="grid gap-x-12 text-sm @4xl:grid-cols-2">
        <Stat label="Precision" value={formatRate(totals.precision)} />
        <Stat label="Recall" value={formatRate(totals.recall)} />
        <Stat label="F1" value={formatRate(totals.f1)} />
        <Stat
          label="Clean-case false positives"
          value={formatNumber(clean.falsePositives)}
          caption={clean.cases === 0 ? 'no clean case ran' : `in ${pluralise(clean.withFalsePositives, 'case')}`}
        />
        <Stat label="Cost per review" value={formatUsd(totals.costPerReviewUsd)} />
        <Stat
          label="Total spend"
          value={formatUsd(totals.costUsd)}
          caption={`budget ${formatBudget(config.budgetUsd)}`}
        />
        <Stat
          label="Latency p50 / p95"
          value={formatLatency(totals.latencyMs)}
          caption={totals.latencyMs ? `mean ${formatSeconds(totals.latencyMs.mean)}` : undefined}
        />
        <Stat label="Errors" value={formatNumber(totals.errors)} caption={`of ${totals.casesRun} reviews run`} />
        {totals.tokens.perReview !== null && (
          <Stat label="Tokens per review" value={formatNumber(Math.round(totals.tokens.perReview))} caption="mean" />
        )}
        {totals.stepsMean !== null && (
          <Stat label="Steps per review" value={totals.stepsMean.toFixed(1)} caption="mean" />
        )}
      </dl>

      <p className="max-w-[74ch] text-sm text-muted-foreground" data-testid="eval-counts">
        {formatNumber(totals.tp)} true positives, {pluralise(totals.fp, 'false positive')},{' '}
        {pluralise(totals.fn, 'missed bug')}, {pluralise(totals.neutral, 'neutral finding')} over{' '}
        {pluralise(totals.casesRun, 'review')}. Metered at {formatPrice(result.price.inputPerMTok)} input /{' '}
        {formatPrice(result.price.outputPerMTok)} output per million tokens (prices as of {result.price.asOf}).
      </p>

      {totals.verification && <VerifierEffect verification={totals.verification} totals={totals} />}

      <div className="grid gap-x-12 gap-y-6 @4xl:grid-cols-2">
        <RecallTable
          title="Recall by category"
          rows={FINDING_CATEGORIES.map((category) => ({
            key: category,
            label: CATEGORY_CONFIG[category].label,
            group: result.byCategory[category],
          }))}
        />
        <RecallTable
          title="Recall by severity"
          rows={SEVERITIES.map((severity) => ({
            key: severity,
            label: SEVERITY_LABELS[severity],
            group: result.bySeverity[severity],
          }))}
        />
      </div>

      <Disclosure
        summary={`Per-case results (${result.cases.length} cases)`}
        summaryClassName={cn(GUTTER_SUMMARY, 'w-fit pr-2.5 text-foreground')}
        contentClassName="pt-2"
      >
        <CaseTable
          cases={result.cases}
          label={`Per-case results of ${provider} ${config.model}, ${config.mode}`}
          languageLabels={LANGUAGE_LABELS}
        />
      </Disclosure>
    </article>
  );
}

/** `35 of 41` as a figure and a bar, with what fell short of it right below. In every one a fuller bar is better. */
function Outcome({
  label,
  value,
  of,
  none,
  rest,
}: {
  label: string;
  value: number;
  of: number;
  none: string;
  rest: string;
}) {
  return (
    <li className="min-w-0">
      <p className="text-sm font-medium">{label}</p>
      {of === 0 ? (
        <p className="mt-1.5 text-sm text-muted-foreground">{none}</p>
      ) : (
        <>
          <p className="mt-0.5 text-xl font-semibold">
            {formatNumber(value)} <span className="text-md font-normal text-muted-foreground">of {formatNumber(of)}</span>
          </p>
          <Meter value={value} of={of} className="mt-1.5" />
          <p className="mt-1.5 text-sm text-muted-foreground">{rest}</p>
        </>
      )}
    </li>
  );
}

/** What the merge step and the verifier changed in a multi-agent run, over the same cases. */
function VerifierEffect({
  verification,
  totals,
}: {
  verification: EvalVerificationTotals;
  totals: PublishedEvalResults['totals'];
}) {
  const rows = [
    { label: 'Precision', before: verification.precisionBefore, after: totals.precision },
    { label: 'Recall', before: verification.recallBefore, after: totals.recall },
    { label: 'F1', before: verification.f1Before, after: totals.f1 },
  ];
  return (
    <section aria-label="What the verifier changed" className="space-y-2">
      <h4 className="text-sm font-semibold">What the verifier changed</h4>
      <p className="max-w-[74ch] text-sm text-muted-foreground" data-testid="eval-verification">
        The specialists reported {pluralise(verification.reported, 'finding')}. {leftOutSentence(verification)} The rates before it are over the same cases.
      </p>
      <table className="w-full max-w-[38rem] text-left text-sm">
        <caption className="sr-only">Rates before and after the verifier</caption>
        <thead className="text-muted-foreground">
          <tr>
            <th scope="col" className="py-1 pr-4 font-normal">
              Rate
            </th>
            <th scope="col" className="py-1 pr-4 text-right font-normal">
              Before
            </th>
            <th scope="col" className="py-1 pr-4 text-right font-normal">
              After
            </th>
            <th scope="col" className="py-1 text-right font-normal">
              Difference
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ label, before, after }) => (
            <tr key={label} className="border-t border-border">
              <th scope="row" className="py-1.5 pr-4 font-normal">
                {label}
              </th>
              <td className="py-1.5 pr-4 text-right">{formatRate(before)}</td>
              <td className="py-1.5 pr-4 text-right font-semibold">{formatRate(after)}</td>
              <td className="py-1.5 text-right text-foreground-soft">{rateDifference(before, after)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** "2 were merged as duplicates and the verifier dropped 1.", without the half that did not happen. */
function leftOutSentence({ merged, dropped }: EvalVerificationTotals): string {
  const mergedPart = `${formatNumber(merged)} ${merged === 1 ? 'was merged as a duplicate' : 'were merged as duplicates'}`;
  const droppedPart = `the verifier dropped ${formatNumber(dropped)}`;
  if (merged > 0 && dropped > 0) return `${mergedPart} and ${droppedPart}.`;
  if (merged > 0) return `${mergedPart}, and the verifier dropped none.`;
  return dropped > 0 ? `${capitalise(droppedPart)}.` : 'None was a duplicate, and the verifier dropped none.';
}

interface RecallRow {
  key: string;
  label: string;
  group: EvalGroupRecall;
}

function RecallTable({ title, rows }: { title: string; rows: RecallRow[] }) {
  const planted = rows.filter((row) => row.group.expected > 0);
  return (
    <div className="min-w-0 space-y-2">
      <h4 className="text-sm font-semibold">{title}</h4>
      {planted.length === 0 ? (
        <p className="text-sm text-muted-foreground">No planted bugs in the cases that ran.</p>
      ) : (
        <table className="w-full text-left text-sm">
          <caption className="sr-only">{title}</caption>
          <thead className="text-muted-foreground">
            <tr>
              <th scope="col" className="py-1 pr-4 font-normal">
                {title.endsWith('category') ? 'Category' : 'Severity'}
              </th>
              <th scope="col" className="w-full py-1 pr-4 font-normal">
                Found
              </th>
              <th scope="col" className="py-1 text-right font-normal">
                Recall
              </th>
            </tr>
          </thead>
          <tbody>
            {planted.map(({ key, label, group }) => (
              <tr key={key} className="border-t border-border">
                <th scope="row" className="py-1.5 pr-4 font-normal whitespace-nowrap">
                  {label}
                </th>
                <td className="py-1.5 pr-4">
                  <span className="flex items-center gap-3">
                    <span className="min-w-14 whitespace-nowrap">
                      {group.matched} of {group.expected}
                    </span>
                    <Meter value={group.matched} of={group.expected} className="flex-1" />
                  </span>
                </td>
                <td className="py-1.5 text-right">{formatRate(group.recall)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function Stat({ label, value, caption }: { label: string; value: string; caption?: string }) {
  return (
    <div className="grid grid-cols-[minmax(0,10.5rem)_auto_minmax(0,1fr)] items-baseline gap-x-2 border-t border-border py-1.5 sm:grid-cols-[11rem_7rem_minmax(0,1fr)]">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-semibold">{value}</dd>
      {caption && <dd className="text-muted-foreground max-[23.4rem]:col-start-2">{caption}</dd>}
    </div>
  );
}

function Meta({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 gap-1.5">
      <dt className="shrink-0">{term}:</dt>
      <dd className="min-w-0 text-foreground">{children}</dd>
    </div>
  );
}
