/**
 * The Results section of /evals: the latest published result per config (`getPublishedEvals().results`, newest first),
 * or that there is none yet and how to produce one.
 *
 * Only real runs of the full suite reach the index (`PublishedEvalIndexSchema` refuses simulated and subset results);
 * this view checks again and drops any that slipped through, so a simulated run is never shown as a measurement. A
 * run the budget or an abort stopped early is labelled partial; a run scored on an older suite or matching rule is
 * flagged.
 *
 * Results are grouped by provider + model (the index keeps one result per config id, so at most one per mode). When a
 * model has both a single-agent and a multi-agent result, a side-by-side comparison comes first, then each run.
 * Server component; SDK-free imports only.
 */
import CodeBlock from '@/components/review/CodeBlock';
import ModeComparison from '@/components/evals/ModeComparison';
import { ANCHOR_CLASSES, Code, GUTTER_SUMMARY } from '@/components/evals/parts';
import ResultRun from '@/components/evals/ResultRun';
import { formatBudget } from '@/components/evals/eval-format';
import { Disclosure } from '@/components/ui/disclosure';
import { DEFAULT_EVAL_BUDGET_USD, EVAL_BUDGET_ENV_VAR } from '@/core/evals/budget';
import type { PublishedEvalIndex, PublishedEvalResults } from '@/core/evals/schema';
import { PROVIDER_NAMES } from '@/lib/format';
import { cn } from '@/lib/utils';

export interface EvalResultsViewProps {
  index: PublishedEvalIndex;
}

export default function EvalResultsView({ index }: EvalResultsViewProps) {
  const groups = publishedGroups(index);
  if (groups.length === 0) return <NoResults />;
  const { digest } = index.suite;

  return (
    <div className="space-y-12">
      {groups.map(({ id, label, results }) => {
        const single = results.find((result) => result.config.mode === 'single-agent');
        const multi = results.find((result) => result.config.mode === 'multi-agent');
        const compared = single !== undefined && multi !== undefined;
        return (
          <div
            key={id}
            id={id}
            className={cn(ANCHOR_CLASSES, 'space-y-10')}
            data-testid={compared ? 'eval-model-group' : undefined}
            aria-label={label}
            role="group"
          >
            {compared && <ModeComparison single={single} multi={multi} />}
            {(compared ? [single, multi] : results).map((result) => (
              <ResultRun key={result.id} result={result} suiteDigest={digest} />
            ))}
          </div>
        );
      })}
    </div>
  );
}

export interface PublishedGroup {
  /** An anchor for the contents list. */
  id: string;
  /** "Anthropic claude-opus-5-5". */
  label: string;
  results: PublishedEvalResults[];
}

/** Publishable results by provider + model, each group where its first (newest) result is in the index. */
export function publishedGroups(index: PublishedEvalIndex): PublishedGroup[] {
  const groups = new Map<string, PublishedGroup>();
  for (const result of index.results.filter(isPublishable)) {
    const { provider, model } = result.config;
    const key = `${provider}/${model}`;
    const group = groups.get(key);
    if (group) group.results.push(result);
    else {
      groups.set(key, {
        id: `results-${key.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
        label: `${PROVIDER_NAMES[provider] ?? provider} ${model}`,
        results: [result],
      });
    }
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

/** Says why there is nothing and what will be here. No metric is named and no number shown, so nothing reads as one. */
function NoResults() {
  return (
    <div data-testid="eval-no-results">
      <h3 className="text-md font-semibold">No results published yet</h3>
      <div className="mt-1.5 max-w-[68ch] space-y-2 text-foreground-soft">
        <p>
          This page only shows what was measured: a run of the whole suite against a real AI model. None has been
          published so far.
        </p>
        <p>
          Once there is one, you will see how many planted bugs the reviewer found, which ones it missed, how often it
          was wrong, and what a review cost.
        </p>
      </div>
      <Disclosure
        summary="Run the benchmark yourself"
        className="mt-4 max-w-[46rem]"
        summaryClassName={cn(GUTTER_SUMMARY, 'w-fit pr-2.5 text-foreground')}
        contentClassName="space-y-3 pt-2 pb-1 text-sm text-muted-foreground"
      >
        <CodeBlock label="Benchmark a real model" code="npm run eval -- --live" />
        <p>
          Needs <Code>ANTHROPIC_API_KEY</Code> or <Code>OPENAI_API_KEY</Code> set, and spends real tokens.{' '}
          <Code>{EVAL_BUDGET_ENV_VAR}</Code> caps spend (default {formatBudget(DEFAULT_EVAL_BUDGET_USD)}).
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
      </Disclosure>
    </div>
  );
}
