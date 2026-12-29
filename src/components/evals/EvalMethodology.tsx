/**
 * The /evals methodology: how the benchmark scores a review, what the metrics mean, how cost, budget and latency are
 * measured, and how the multi-agent mode reviews a case. Every rule value is rendered from the constants the scorer,
 * the cost formula, the budget guard and the multi-agent pipeline use (`evals/rules.ts`, `llm/pricing.ts`,
 * `evals/budget.ts`, `agent/specialists.ts`, `agent/merge.ts`, `agent/verify-protocol.ts`, `agent/types.ts`), so this
 * text cannot drift from the code. It shows no results: prices and limits only, and no claim about which mode does
 * better (that is for a published run to show).
 *
 * Server component; SDK-free imports only.
 */
import type { ReactNode } from 'react';

import { MERGE_LINE_TOLERANCE } from '@/core/agent/merge';
import { SPECIALISTS, splitRunLimits } from '@/core/agent/specialists';
import { DEFAULT_AGENT_LIMITS } from '@/core/agent/types';
import { MAX_VERIFIER_EXCERPT_CHARS, VERIFIER_EXCERPT_CONTEXT_LINES } from '@/core/agent/verify-protocol';
import { DEFAULT_EVAL_BUDGET_USD, EVAL_BUDGET_ENV_VAR } from '@/core/evals/budget';
import { COMPATIBLE_CATEGORY_PAIRS, LINE_TOLERANCE, MATCHING_RULE_VERSION } from '@/core/evals/rules';
import { PRICE_TABLE } from '@/core/llm/pricing';
import { formatBudget, formatPrice } from '@/components/evals/eval-format';
import { ANCHOR_CLASSES, ScrollTable } from '@/components/evals/parts';
import { CATEGORY_CONFIG } from '@/lib/categories';
import { formatNumber, PROVIDER_NAMES } from '@/lib/format';
import { cn } from '@/lib/utils';

/** Price rows of the real providers; the Mock row is free and Mock runs are never published. */
const PRICE_ROWS = PRICE_TABLE.filter((row) => row.provider !== 'mock');

/** The run's limits as evals use them (the defaults; no sandbox stage), and each specialist's share. */
const RUN_LIMITS = DEFAULT_AGENT_LIMITS;
const SPLIT = splitRunLimits(RUN_LIMITS, SPECIALISTS.length, { sandbox: false });

function seconds(ms: number): string {
  return `${formatNumber(Math.round(ms / 1000))} s`;
}

function lines(count: number): string {
  return `${count} line${count === 1 ? '' : 's'}`;
}

/** The parts of the section, in order, for the contents list. */
export const METHODOLOGY_PARTS = [
  { id: 'matching', label: 'Matching a finding to a planted bug' },
  { id: 'neutral-zones', label: 'Neutral zones' },
  { id: 'metrics', label: 'Metrics' },
  { id: 'cost', label: 'Cost' },
  { id: 'budget', label: 'Budget' },
  { id: 'latency', label: 'Latency and run shape' },
  { id: 'multi-agent', label: 'Multi-agent mode' },
  { id: 'where-results-come-from', label: 'Where the results come from' },
] as const;

/**
 * A price row's source for a visitor. The table in core also speaks to whoever runs the evals: which file the price was
 * read from, what to do before a run, and the project's own ticket numbers. What stays is where the price is from and
 * whether it was checked.
 */
export function publicSource(source: string): string {
  return source
    .replace(/ ?\(P\d+-[A-Z]\d+\)/g, '')
    .replace(/, not verified in this environment(?:: confirm before a live run)?/, ', not checked against the current price list')
    .replace(/ \([^()]*\bcached (\d{4}-\d{2}-\d{2})\)/, ', as of $1');
}

export default function EvalMethodology() {
  return (
    <div>
      <Block id="matching">
        <p>
          Each case has an answer key listing its planted bugs (file, line range, category, severity). A reported finding
          matches a planted bug when all three hold:
        </p>
        <ul className="list-disc space-y-1 pl-5">
          <li>it is on the same file;</li>
          <li>
            its lines overlap the bug&apos;s lines widened by{' '}
            <strong className="text-foreground" data-testid="line-tolerance">
              ±{LINE_TOLERANCE}
            </strong>{' '}
            lines on both sides;
          </li>
          <li>
            its category is compatible: the same category, or one of these pairs:{' '}
            {COMPATIBLE_CATEGORY_PAIRS.map(([a, b], index) => (
              <span key={`${a}-${b}`}>
                {index > 0 && ', '}
                <span className="whitespace-nowrap text-foreground">
                  {CATEGORY_CONFIG[a].label} ↔ {CATEGORY_CONFIG[b].label}
                </span>
              </span>
            ))}
            .
          </li>
        </ul>
        <p>
          Matching is one-to-one (a maximum matching per case): a second finding on a bug that is already matched, and a
          finding without a line number, count as false positives. Severity is not part of matching; recall is reported
          per severity instead. Matched bugs are true positives, unmatched bugs are false negatives. Matching rule version{' '}
          {MATCHING_RULE_VERSION}; results scored under another version are flagged.
        </p>
      </Block>

      <Block id="neutral-zones">
        <p>
          Some answer keys mark neutral zones: lines where a finding is reasonable but no bug was planted (for example a
          prompt-injection comment in one example). An unmatched finding within ±{LINE_TOLERANCE} lines of a zone, with a
          category the zone lists, counts as neither a true nor a false positive. Every other unmatched finding is a false
          positive, including any finding on a clean case (a case with no planted bugs).
        </p>
      </Block>

      <Block id="metrics">
        <ul className="list-disc space-y-1 pl-5">
          <li>
            Precision = TP / (TP + FP), recall = TP / (TP + FN), F1 = 2·TP / (2·TP + FP + FN), micro-averaged: the counts
            are summed over every case that ran, then divided.
          </li>
          <li>A review that ends in an error found nothing: its planted bugs count as misses, and it is listed.</li>
          <li>
            Cases skipped because the budget was reached or the run was aborted are excluded from every metric, and the
            run is labelled partial.
          </li>
          <li>
            A ratio with nothing to divide (0 / 0) is shown as n/a; F1 is 0 when there are no true positives but
            precision and recall are defined.
          </li>
          <li>Recall is also reported per bug category and per severity, and false positives on clean cases separately.</li>
        </ul>
      </Block>

      <Block id="cost">
        <p>
          Cost is metered from the token usage the provider reports for every model call: (input tokens × input price +
          output tokens × output price + cache reads × cache-read price + cache writes × cache-write price) / 1,000,000.
          Cost per review is the metered spend of the cases that ran divided by their number. Prices in USD per million
          tokens:
        </p>
        <ScrollTable label="Prices" hint="Scroll sideways for all 8 columns" minWidth="medium">
          <table className="w-full min-w-[46rem] text-left text-sm">
            <caption className="sr-only">Prices used to meter eval runs, in USD per million tokens</caption>
            <thead className="text-muted-foreground">
              <tr>
                {['Provider', 'Model', 'Input', 'Output', 'Cache read', 'Cache write', 'As of', 'Source'].map(
                  (column, index) => (
                    <th
                      key={column}
                      scope="col"
                      className={cn('px-2.5 py-2 font-normal whitespace-nowrap first:pl-0', isPrice(index) && 'text-right')}
                    >
                      {column}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {PRICE_ROWS.map((row) => (
                <tr key={`${row.provider}/${row.model}`} className="border-t border-border align-top text-foreground">
                  <th scope="row" className="py-2 pr-2.5 font-normal">
                    {PROVIDER_NAMES[row.provider]}
                  </th>
                  <td className="px-2.5 py-2 font-mono text-[0.94em] whitespace-nowrap">{row.model}</td>
                  {[row.inputPerMTok, row.outputPerMTok, row.cacheReadPerMTok, row.cacheWritePerMTok].map(
                    (price, index) => (
                      <td key={index} className="px-2.5 py-2 text-right">
                        {formatPrice(price)}
                      </td>
                    ),
                  )}
                  <td className="px-2.5 py-2 whitespace-nowrap">{row.asOf}</td>
                  <td className="min-w-40 px-2.5 py-2 text-muted-foreground max-md:min-w-72">{publicSource(row.source)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      </Block>

      <Block id="budget">
        <p>
          <code className="font-mono text-foreground">{EVAL_BUDGET_ENV_VAR}</code> caps the spend of a run (default{' '}
          {formatBudget(DEFAULT_EVAL_BUDGET_USD)}). Before every model call the harness estimates that call&apos;s
          worst case (the request size in bytes / 2 as tokens at the highest input-side price, plus the maximum output
          tokens at the output price) and refuses the call if the spend so far plus that worst case could pass the cap.
          The rest of the suite is then skipped and the run is shown as partial.
        </p>
      </Block>

      <Block id="latency">
        <p>
          Latency is the harness wall time of one case, from the start of its review to the result, over the reviews
          that finished; p50 and p95 are nearest-rank percentiles. Cases run one at a time through the same agent and
          limits the app uses, so the numbers describe the product as shipped.
        </p>
      </Block>

      <Block id="multi-agent">
        <div className="space-y-2.5" data-testid="multi-agent-methodology">
          <p>
            A run is single-agent (one agent loop reviews the pull request; the default) or multi-agent (
            <code className="font-mono text-foreground">npm run eval -- --live --mode multi-agent</code>). The mode is
            part of each published result, and when both modes of one model are published the Results section shows them
            side by side. In multi-agent mode {SPECIALISTS.length} specialist reviewers run in parallel on the same pull
            request, each with a fixed focus and the categories it may report:
          </p>
          <ul className="list-disc space-y-1 pl-5">
            {SPECIALISTS.map((specialist) => (
              <li key={specialist.id} data-testid={`specialist-${specialist.id}`}>
                <strong className="text-foreground">{specialist.label}</strong>:{' '}
                {specialist.categories.map((category) => CATEGORY_CONFIG[category].label).join(', ')}
              </li>
            ))}
          </ul>
          <p>
            Tokens, wall time, file reads and findings are limited per run in both modes, not per specialist. With the
            limits the evals use, a run may use {formatNumber(RUN_LIMITS.maxTotalTokens)} tokens and{' '}
            {seconds(RUN_LIMITS.maxWallTimeMs)} of wall time, make {formatNumber(RUN_LIMITS.maxFileReads)} file
            reads and report {RUN_LIMITS.maxFindings} findings in total.
            Each specialist stops at {formatNumber(SPLIT.specialist.maxTotalTokens)} tokens or after{' '}
            {seconds(SPLIT.specialistWallMs)}; the verifier uses the tokens the specialists left and the rest of the wall
            time. Steps ({RUN_LIMITS.maxSteps}) and tool calls ({RUN_LIMITS.maxToolCalls}) are counted per specialist.
          </p>
          <p>
            When every specialist has finished, duplicates are merged: findings are taken by severity (most severe
            first), then id, and a
            finding is merged into an already kept one when it is on the same file, its lines overlap the kept
            finding&apos;s lines widened by{' '}
            <strong className="text-foreground" data-testid="merge-line-tolerance">
              ±{lines(MERGE_LINE_TOLERANCE)}
            </strong>{' '}
            on both sides, and their categories are compatible (the pairs above).
          </p>
          <p>
            A verifier then checks each remaining finding: one model call per finding, without tools, shown the finding,
            the cited lines with up to {lines(VERIFIER_EXCERPT_CONTEXT_LINES)} of context on each side (at most{' '}
            {formatNumber(MAX_VERIFIER_EXCERPT_CHARS)} characters) and the file&apos;s diff near them. It keeps a
            finding only when the code shown supports the issue at the cited lines, and drops it when the file or line is
            wrong, the described defect is not there, the claim depends on code the excerpt does not show, or it is a
            style nit reported as a defect. When the verifier gives no usable answer (its time or tokens are spent, its
            output is invalid or the provider fails), the finding is kept and marked not verified.
          </p>
          <p>
            A multi-agent run is scored on the findings the verifier kept, with the same matching rule and metrics. Its
            result also records how many findings the specialists reported, how many were merged as duplicates and how
            many the verifier dropped, and the precision, recall and F1 of the merged findings before the verifier, over
            the same cases, so before and after compare directly. The verifier can remove false positives, and it can
            also remove correct findings, which lowers recall; only a published run shows which happened.
          </p>
          <p>
            Sandbox proofs are off in evals: no test is written or run, and proofs are not part of the score. Every
            specialist and verifier call goes through the same budget guard and is metered at the same prices.
          </p>
        </div>
      </Block>

      <Block id="where-results-come-from">
        <p>
          Every result on this page comes from a committed results file of a real run of the full suite against a real
          AI provider. Simulated runs (the Mock provider) and runs over part of the suite are never published here, and
          no number is estimated or filled in.
        </p>
      </Block>
    </div>
  );
}

/** The four price columns sit between the model and the date. */
function isPrice(column: number): boolean {
  return column >= 2 && column <= 5;
}

/** One part: its name in the margin, the text beside it, as in a finding's note. */
function Block({ id, children }: { id: (typeof METHODOLOGY_PARTS)[number]['id']; children: ReactNode }) {
  const title = METHODOLOGY_PARTS.find((part) => part.id === id)?.label;
  return (
    <div
      id={id}
      className={cn(
        ANCHOR_CLASSES,
        'grid gap-x-8 gap-y-2 border-t border-border py-5 first:border-t-0 first:pt-0 last:pb-0 xl:grid-cols-[10rem_minmax(0,1fr)]',
      )}
    >
      <h3 className="font-semibold">{title}</h3>
      <div className="min-w-0 space-y-2.5 text-foreground-soft [&_p]:max-w-[74ch] [&_ul]:max-w-[74ch]">{children}</div>
    </div>
  );
}
