/**
 * The /evals methodology: how the benchmark scores a review, what the metrics mean, how cost, budget and latency are
 * measured. Every rule value is rendered from the constants the scorer, the cost formula and the budget guard use
 * (`evals/rules.ts`, `llm/pricing.ts`, `evals/budget.ts`), so this text cannot drift from the code. It shows no
 * results: prices and limits only.
 *
 * Server component; SDK-free imports only.
 */
import type { ReactNode } from 'react';

import { DEFAULT_EVAL_BUDGET_USD, EVAL_BUDGET_ENV_VAR } from '@/core/evals/budget';
import { COMPATIBLE_CATEGORY_PAIRS, LINE_TOLERANCE, MATCHING_RULE_VERSION } from '@/core/evals/rules';
import { PRICE_TABLE } from '@/core/llm/pricing';
import type { ProviderId } from '@/core/llm/types';
import { CATEGORY_CONFIG } from '@/lib/categories';

const PROVIDER_NAMES: Record<ProviderId, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  mock: 'Mock provider',
};

const priceFormat = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 3,
});

const budgetFormat = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

/** Price rows of the real providers; the Mock row is free and Mock runs are never published. */
const PRICE_ROWS = PRICE_TABLE.filter((row) => row.provider !== 'mock');

export default function EvalMethodology() {
  return (
    <div className="space-y-6 text-sm leading-relaxed">
      <Block title="Matching a finding to a planted bug">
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

      <Block title="Neutral zones">
        <p>
          Some answer keys mark neutral zones: lines where a finding is reasonable but no bug was planted (for example a
          prompt-injection comment in one example). An unmatched finding within ±{LINE_TOLERANCE} lines of a zone, with a
          category the zone lists, counts as neither a true nor a false positive. Every other unmatched finding is a false
          positive, including any finding on a clean case (a case with no planted bugs).
        </p>
      </Block>

      <Block title="Metrics">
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

      <Block title="Cost">
        <p>
          Cost is metered from the token usage the provider reports for every model call: (input tokens × input price +
          output tokens × output price + cache reads × cache-read price + cache writes × cache-write price) / 1,000,000.
          Cost per review is the metered spend of the cases that ran divided by their number. Prices in USD per million
          tokens:
        </p>
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full min-w-[40rem] text-left text-xs">
            <caption className="sr-only">Prices used to meter eval runs, in USD per million tokens</caption>
            <thead className="bg-muted/40 text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">Provider</th>
                <th scope="col" className="px-3 py-2 font-medium">Model</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Input</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Output</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Cache read</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Cache write</th>
                <th scope="col" className="px-3 py-2 font-medium">As of</th>
                <th scope="col" className="px-3 py-2 font-medium">Source</th>
              </tr>
            </thead>
            <tbody>
              {PRICE_ROWS.map((row) => (
                <tr key={`${row.provider}/${row.model}`} className="border-t border-border align-top">
                  <td className="px-3 py-2">{PROVIDER_NAMES[row.provider]}</td>
                  <td className="px-3 py-2 font-mono whitespace-nowrap">{row.model}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{priceFormat.format(row.inputPerMTok)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{priceFormat.format(row.outputPerMTok)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{priceFormat.format(row.cacheReadPerMTok)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{priceFormat.format(row.cacheWritePerMTok)}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{row.asOf}</td>
                  <td className="px-3 py-2 text-muted-foreground">{row.source}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Block>

      <Block title="Budget">
        <p>
          <code className="font-mono text-foreground">{EVAL_BUDGET_ENV_VAR}</code> caps the spend of a run (default{' '}
          {budgetFormat.format(DEFAULT_EVAL_BUDGET_USD)}). Before every model call the harness estimates that call&apos;s
          worst case (the request size in bytes / 2 as tokens at the highest input-side price, plus the maximum output
          tokens at the output price) and refuses the call if the spend so far plus that worst case could pass the cap.
          The rest of the suite is then skipped and the run is shown as partial.
        </p>
      </Block>

      <Block title="Latency and run shape">
        <p>
          Latency is the harness wall time of one case, from the start of its review to the result, over the reviews
          that finished; p50 and p95 are nearest-rank percentiles. Cases run one at a time through the same agent and
          limits the app uses, so the numbers describe the product as shipped.
        </p>
      </Block>

      <Block title="Nothing is made up">
        <p>
          Every result on this page comes from a committed results file of a real run of the full suite against a real
          AI provider. Simulated runs (the Mock provider) and runs over part of the suite are never published here, and
          no number is estimated or filled in.
        </p>
      </Block>
    </div>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-2">
      <h3 className="text-base font-semibold text-foreground">{title}</h3>
      <div className="space-y-2 text-muted-foreground">{children}</div>
    </div>
  );
}
