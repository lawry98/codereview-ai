/**
 * The Results section of /evals: the latest published result per config (`getPublishedEvals().results`, newest first),
 * or "No results yet" and how to produce one.
 *
 * Only real runs of the full suite reach the index (`PublishedEvalIndexSchema` refuses simulated and subset results);
 * this view checks again and drops any that slipped through, so a simulated run is never shown as a measurement. A
 * run the budget or an abort stopped early is labelled partial; a run scored on an older suite or matching rule is
 * flagged.
 *
 * Results are grouped by provider + model (the index keeps one result per config id, so at most one per mode). When a
 * model has both a single-agent and a multi-agent result, one side-by-side table compares them (with the verifier's
 * before -> after precision and recall for the multi-agent run) above the two result cards; otherwise each result
 * gets its card alone. Server component; SDK-free imports only.
 */
import type { ReactNode } from 'react';
import { AlertTriangle, Info } from 'lucide-react';

import { DEFAULT_EVAL_BUDGET_USD, EVAL_BUDGET_ENV_VAR } from '@/core/evals/budget';
import { LINE_TOLERANCE, MATCHING_RULE_VERSION } from '@/core/evals/rules';
import type {
  EvalCaseResult,
  EvalGroupRecall,
  EvalVerificationTotals,
  PublishedEvalIndex,
  PublishedEvalResults,
} from '@/core/evals/schema';
import type { ProviderId } from '@/core/llm/types';
import { FINDING_CATEGORIES, SEVERITIES, type Severity } from '@/core/review/schema';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { CATEGORY_CONFIG } from '@/lib/categories';
import { SUPPORTED_LANGUAGES } from '@/types';

const PROVIDER_NAMES: Record<ProviderId, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  mock: 'Mock provider',
};

const SEVERITY_LABELS: Record<Severity, string> = {
  critical: 'Critical',
  warning: 'Warning',
  info: 'Info',
};

const LANGUAGE_LABELS = new Map(SUPPORTED_LANGUAGES.map((language) => [language.value, language.label]));

// UTC, so the statically rendered text does not depend on the build host's time zone.
const dateFormat = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' });

const usdFormat = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
});

const budgetFormat = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

export interface EvalResultsViewProps {
  index: PublishedEvalIndex;
}

export default function EvalResultsView({ index }: EvalResultsViewProps) {
  const results = index.results.filter(isPublishable);
  if (results.length === 0) return <NoResults />;
  const suiteDigest = index.suite.digest;

  return (
    <div className="space-y-6">
      {groupByModel(results).map((group) => {
        const single = group.find((result) => result.config.mode === 'single-agent');
        const multi = group.find((result) => result.config.mode === 'multi-agent');
        if (!single || !multi) {
          return group.map((result) => <ResultCard key={result.id} result={result} suiteDigest={suiteDigest} />);
        }
        return (
          <div key={`${single.config.provider}/${single.config.model}`} className="space-y-4" data-testid="eval-model-group">
            <ModeComparison single={single} multi={multi} />
            <ResultCard result={single} suiteDigest={suiteDigest} />
            <ResultCard result={multi} suiteDigest={suiteDigest} />
          </div>
        );
      })}
    </div>
  );
}

/** Results grouped by provider + model, each group where its first (newest) result is in the index. */
function groupByModel(results: PublishedEvalResults[]): PublishedEvalResults[][] {
  const groups = new Map<string, PublishedEvalResults[]>();
  for (const result of results) {
    const key = `${result.config.provider}/${result.config.model}`;
    const group = groups.get(key);
    if (group) group.push(result);
    else groups.set(key, [result]);
  }
  return [...groups.values()];
}

/**
 * Defence in depth: the schema already refuses these, but a simulated (Mock) or subset run must never be rendered as a
 * measurement, whatever reached the index.
 */
function isPublishable(result: PublishedEvalResults): boolean {
  return result.simulated === false && result.subset === false && result.config.provider !== 'mock';
}

function NoResults() {
  return (
    <Card data-testid="eval-no-results">
      <CardHeader>
        <CardTitle className="text-lg">
          <h3>No results yet</h3>
        </CardTitle>
        <CardDescription>No real benchmark run has been published.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm text-muted-foreground">
        <p>
          Results appear after a benchmark run against a real AI provider: <Code>npm run eval -- --live</Code> with{' '}
          <Code>ANTHROPIC_API_KEY</Code> or <Code>OPENAI_API_KEY</Code> set; <Code>{EVAL_BUDGET_ENV_VAR}</Code> caps spend
          (default {budgetFormat.format(DEFAULT_EVAL_BUDGET_USD)}).
        </p>
        <p>
          Add <Code>--mode multi-agent</Code> to benchmark the multi-agent reviewer (specialists, then a verifier); the
          default is single-agent. When both modes of one model are published, they are compared side by side here.
        </p>
        <p>
          Mock runs are simulated and never shown here: <Code>npm run eval</Code> without <Code>--live</Code> runs the
          suite on the Mock provider, needs no key, and writes its output only to the gitignored{' '}
          <Code>evals/local/</Code>.
        </p>
      </CardContent>
    </Card>
  );
}

const MODE_LABELS = { 'single-agent': 'Single-agent', 'multi-agent': 'Multi-agent' } as const;

/**
 * One model's single-agent and multi-agent results side by side. Both columns use the same metrics; the multi-agent
 * column adds the verifier's effect (the merged set before the verifier -> the kept findings, over the same cases).
 */
function ModeComparison({ single, multi }: { single: PublishedEvalResults; multi: PublishedEvalResults }) {
  const provider = PROVIDER_NAMES[single.config.provider] ?? single.config.provider;
  const { model } = single.config;
  const columns = [single, multi];
  const verification = multi.totals.verification;
  const suiteDiffers = single.suite.digest !== multi.suite.digest;
  const ruleDiffers =
    single.matching.version !== multi.matching.version ||
    single.matching.lineTolerance !== multi.matching.lineTolerance;
  const partial = columns.some((result) => !result.complete);

  const rows: { label: string; values: [ReactNode, ReactNode] }[] = [
    { label: 'Precision', values: [formatRate(single.totals.precision), formatRate(multi.totals.precision)] },
    { label: 'Recall', values: [formatRate(single.totals.recall), formatRate(multi.totals.recall)] },
    { label: 'F1', values: [formatRate(single.totals.f1), formatRate(multi.totals.f1)] },
    {
      label: 'Clean cases with false positives',
      values: [cleanCases(single.totals.clean), cleanCases(multi.totals.clean)],
    },
    {
      label: 'Cost per review',
      values: [formatUsd(single.totals.costPerReviewUsd), formatUsd(multi.totals.costPerReviewUsd)],
    },
    { label: 'Latency p50 / p95', values: [formatLatency(single.totals), formatLatency(multi.totals)] },
    {
      label: 'Precision before → after the verifier',
      values: [<NoVerifier key="single" />, beforeAfter(verification?.precisionBefore, multi.totals.precision)],
    },
    {
      label: 'Recall before → after the verifier',
      values: [<NoVerifier key="single" />, beforeAfter(verification?.recallBefore, multi.totals.recall)],
    },
  ];

  return (
    <Card
      role="article"
      data-testid="eval-comparison"
      aria-label={`${provider} ${model}: single-agent and multi-agent`}
      className="gap-5"
    >
      <CardHeader className="gap-3">
        <CardTitle className="text-lg">
          <h3>
            {provider} <span className="font-mono">{model}</span>: single-agent and multi-agent
          </h3>
        </CardTitle>
        <CardDescription>
          The same model on the same benchmark, reviewed by one agent and by specialists followed by a verifier. Each
          column is one published run; its card below has the details.
        </CardDescription>
        {suiteDiffers && (
          <Note>These two runs reviewed different versions of the suite, so their numbers do not compare directly.</Note>
        )}
        {ruleDiffers && (
          <Note>These two runs were scored under different matching rules, so their numbers do not compare directly.</Note>
        )}
        {partial && (
          <Note>
            A partial run covers only the cases that ran before it stopped, so its numbers do not compare directly with
            the other column.
          </Note>
        )}
      </CardHeader>
      <CardContent>
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full min-w-[32rem] text-left text-sm">
            <caption className="sr-only">
              Single-agent and multi-agent results for {provider} {model}
            </caption>
            <thead className="bg-muted/40 text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">Metric</th>
                {columns.map((result) => (
                  <th key={result.id} scope="col" className="px-3 py-2 text-right font-medium">
                    {MODE_LABELS[result.config.mode]}
                    {!result.complete && ' (partial)'}
                    <span className="block font-normal">
                      <time dateTime={result.createdAt}>{dateFormat.format(new Date(result.createdAt))}</time>
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.label} className="border-t border-border">
                  <th scope="row" className="px-3 py-2 font-normal">{row.label}</th>
                  {row.values.map((value, column) => (
                    <td key={column} className="px-3 py-2 text-right tabular-nums">{value}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}

function NoVerifier() {
  return <span className="text-muted-foreground">no verifier</span>;
}

/** `before → after`, both 3-dp rates (n/a when undefined); n/a when the result has no verification totals. */
function beforeAfter(before: number | null | undefined, after: number | null): string {
  if (before === undefined) return 'n/a';
  return `${formatRate(before)} → ${formatRate(after)}`;
}

function cleanCases(clean: PublishedEvalResults['totals']['clean']): string {
  return clean.cases === 0 ? 'no clean case ran' : `${clean.withFalsePositives} of ${clean.cases}`;
}

function formatLatency(totals: PublishedEvalResults['totals']): string {
  return totals.latencyMs ? `${formatSeconds(totals.latencyMs.p50)} / ${formatSeconds(totals.latencyMs.p95)}` : 'n/a';
}

function ResultCard({ result, suiteDigest }: { result: PublishedEvalResults; suiteDigest: string }) {
  const { totals, config } = result;
  const provider = PROVIDER_NAMES[config.provider] ?? config.provider;
  const partial = !result.complete;
  const suiteChanged = result.suite.digest !== suiteDigest;
  const ruleChanged =
    result.matching.version !== MATCHING_RULE_VERSION || result.matching.lineTolerance !== LINE_TOLERANCE;

  return (
    <Card
      role="article"
      data-testid="eval-result"
      aria-label={`${provider} ${config.model} (${config.mode})`}
      className="gap-5"
    >
      <CardHeader className="gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline">{config.mode}</Badge>
          {partial && (
            <Badge
              variant="outline"
              className="bg-amber-500/15 text-amber-500 border-amber-500/40"
              data-testid="eval-partial"
            >
              <AlertTriangle aria-hidden />
              Partial: {totals.casesRun} of {result.cases.length} cases
              {result.stoppedReason ? `, stopped: ${result.stoppedReason}` : ''}
            </Badge>
          )}
        </div>
        <CardTitle className="text-lg">
          <h3>
            {provider} <span className="font-mono">{config.model}</span>
          </h3>
        </CardTitle>
        <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-muted-foreground">
          <Meta term="Run" value={<time dateTime={result.createdAt}>{dateFormat.format(new Date(result.createdAt))}</time>} />
          <Meta
            term="Commit"
            value={result.commit ? <span className="font-mono">{result.commit.slice(0, 7)}</span> : 'unknown'}
          />
          <Meta term="Results file" value={<span className="font-mono break-all">{result.id}.json</span>} />
        </dl>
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
      </CardHeader>

      <CardContent className="space-y-6">
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Stat label="Precision" value={formatRate(totals.precision)} />
          <Stat label="Recall" value={formatRate(totals.recall)} />
          <Stat label="F1" value={formatRate(totals.f1)} />
          <Stat label="Cost per review" value={formatUsd(totals.costPerReviewUsd)} />
          <Stat
            label="Total spend"
            value={formatUsd(totals.costUsd)}
            caption={`budget ${budgetFormat.format(config.budgetUsd)}`}
          />
          <Stat label="Latency p50 / p95" value={formatLatency(totals)} />
          <Stat label="Errors" value={String(totals.errors)} caption={`of ${totals.casesRun} reviews run`} />
          <Stat
            label="Clean-case false positives"
            value={String(totals.clean.falsePositives)}
            caption={cleanCaption(totals.clean)}
          />
        </dl>

        <p className="text-sm text-muted-foreground" data-testid="eval-counts">
          {totals.tp} true positives, {totals.fp} false positives, {totals.fn} missed bugs, {totals.neutral} neutral
          findings over {totals.casesRun} reviews. Metered at {usdFormat.format(result.price.inputPerMTok)} input /{' '}
          {usdFormat.format(result.price.outputPerMTok)} output per million tokens (prices as of {result.price.asOf}).
        </p>

        {totals.verification && <VerificationLine verification={totals.verification} />}

        <div className="grid gap-6 md:grid-cols-2">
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

        <details className="rounded-lg border border-border">
          <summary className="cursor-pointer px-4 py-3 text-sm font-medium">
            Per-case results ({result.cases.length} cases)
          </summary>
          <CaseTable cases={result.cases} />
        </details>
      </CardContent>
    </Card>
  );
}

/** What the merge step and the verifier changed in a multi-agent run, and its scores before the verifier. */
function VerificationLine({ verification }: { verification: EvalVerificationTotals }) {
  return (
    <p className="text-sm text-muted-foreground" data-testid="eval-verification">
      Verifier: the specialists reported {verification.reported} findings, {verification.merged} were merged as
      duplicates and the verifier dropped {verification.dropped}. Before the verifier, over the same cases: precision{' '}
      {formatRate(verification.precisionBefore)}, recall {formatRate(verification.recallBefore)}, F1{' '}
      {formatRate(verification.f1Before)}.
    </p>
  );
}

interface RecallRow {
  key: string;
  label: string;
  group: EvalGroupRecall;
}

function RecallTable({ title, rows }: { title: string; rows: RecallRow[] }) {
  const planted = rows.filter((row) => row.group.expected > 0);
  return (
    <div className="space-y-2">
      <h4 className="text-sm font-semibold">{title}</h4>
      {planted.length === 0 ? (
        <p className="text-sm text-muted-foreground">No planted bugs in the cases that ran.</p>
      ) : (
        <table className="w-full text-left text-sm">
          <caption className="sr-only">{title}</caption>
          <thead className="text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="py-1 font-medium">
                {title.endsWith('category') ? 'Category' : 'Severity'}
              </th>
              <th scope="col" className="py-1 text-right font-medium">Found / planted</th>
              <th scope="col" className="py-1 text-right font-medium">Recall</th>
            </tr>
          </thead>
          <tbody>
            {planted.map((row) => (
              <tr key={row.key} className="border-t border-border">
                <th scope="row" className="py-1 font-normal">{row.label}</th>
                <td className="py-1 text-right tabular-nums">
                  {row.group.matched} / {row.group.expected}
                </td>
                <td className="py-1 text-right tabular-nums">{formatRate(row.group.recall)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function CaseTable({ cases }: { cases: EvalCaseResult[] }) {
  return (
    <div className="overflow-x-auto border-t border-border">
      <table className="w-full min-w-[48rem] text-left text-xs">
        <caption className="sr-only">Per-case results</caption>
        <thead className="bg-muted/40 text-muted-foreground">
          <tr>
            <th scope="col" className="px-3 py-2 font-medium">Case</th>
            <th scope="col" className="px-3 py-2 font-medium">Languages</th>
            <th scope="col" className="px-3 py-2 font-medium">Status</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Planted</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Found</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Missed</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">False positives</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Neutral</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Latency</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Cost</th>
          </tr>
        </thead>
        <tbody>
          {cases.map((result) => {
            const skipped = result.status === 'skipped';
            return (
              <tr key={result.id} className="border-t border-border" data-testid={`eval-case-${result.id}`}>
                <th scope="row" className="px-3 py-2 font-mono font-normal">
                  {result.id}
                  {result.clean && <span className="ml-1 font-sans text-muted-foreground">(clean)</span>}
                </th>
                <td className="px-3 py-2">
                  {result.languages.map((language) => LANGUAGE_LABELS.get(language) ?? language).join(', ')}
                </td>
                <td className="px-3 py-2">{caseStatus(result)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{result.expected.length}</td>
                <td className="px-3 py-2 text-right tabular-nums">{skipped ? '-' : result.tp}</td>
                <td className="px-3 py-2 text-right tabular-nums">{skipped ? '-' : result.fn}</td>
                <td className="px-3 py-2 text-right tabular-nums">{skipped ? '-' : result.fp}</td>
                <td className="px-3 py-2 text-right tabular-nums">{skipped ? '-' : result.neutral.length}</td>
                <td className="px-3 py-2 text-right tabular-nums">
                  {result.latencyMs === null ? '-' : formatSeconds(result.latencyMs)}
                </td>
                <td className="px-3 py-2 text-right tabular-nums">{skipped ? '-' : formatUsd(result.costUsd)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function caseStatus(result: EvalCaseResult): string {
  if (result.status === 'skipped') return `skipped (${result.skipReason ?? 'unknown'})`;
  if (result.status === 'error') return `error (${result.errorCode ?? 'unknown'})`;
  return result.stopReason && result.stopReason !== 'finished' ? `done (${result.stopReason})` : 'done';
}

function cleanCaption(clean: PublishedEvalResults['totals']['clean']): string {
  if (clean.cases === 0) return 'no clean case ran';
  return `${clean.withFalsePositives} of ${clean.cases} clean cases flagged`;
}

function Stat({ label, value, caption }: { label: string; value: string; caption?: string }) {
  return (
    <div className="rounded-lg border border-border bg-background/40 p-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-lg font-semibold tabular-nums">{value}</dd>
      {caption && <dd className="text-xs text-muted-foreground">{caption}</dd>}
    </div>
  );
}

function Meta({ term, value }: { term: string; value: ReactNode }) {
  return (
    <div className="flex gap-1.5">
      <dt>{term}:</dt>
      <dd className="text-foreground">{value}</dd>
    </div>
  );
}

function Note({ children }: { children: ReactNode }) {
  return (
    <p
      role="note"
      className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-500"
    >
      <Info aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

function Code({ children }: { children: ReactNode }) {
  return <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-foreground">{children}</code>;
}

/** A rate in [0, 1] to 3 decimals; `n/a` when undefined. */
function formatRate(value: number | null): string {
  return value === null ? 'n/a' : value.toFixed(3);
}

/** USD with 2 to 4 decimals; `n/a` when undefined. */
function formatUsd(value: number | null): string {
  return value === null ? 'n/a' : usdFormat.format(value);
}

/** Milliseconds as seconds with one decimal. */
function formatSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}
