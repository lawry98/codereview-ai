/**
 * Number formats of the evals page: one per kind of number, so figures of the same kind always look the same. Rates
 * are shown to 3 decimals and never as percentages; a rate that has nothing to divide is "n/a".
 */
import type { EvalCaseResult, PublishedEvalResults } from '@/core/evals/schema';
import { formatNumber } from '@/lib/format';

const usdFormat = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const wholeUsdFormat = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});
const priceFormat = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 3,
});

const RATE_DIGITS = 3;
const MINUS = '−';

/** A rate in [0, 1]: `0.854`. */
export function formatRate(value: number | null): string {
  return value === null ? 'n/a' : value.toFixed(RATE_DIGITS);
}

/** An amount in dollars and cents; anything that would round to nothing says so instead of claiming to be free. */
export function formatUsd(value: number | null): string {
  if (value === null) return 'n/a';
  return value > 0 && value < 0.005 ? 'under $0.01' : usdFormat.format(value);
}

/** A round amount, such as a budget: `$10`. */
export function formatBudget(value: number): string {
  return wholeUsdFormat.format(value);
}

/** A price per million tokens: `$4.00`, `$0.125`. */
export function formatPrice(value: number): string {
  return priceFormat.format(value);
}

/** Milliseconds as seconds with one decimal: `12.3 s`. */
export function formatSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

export function formatLatency(latency: PublishedEvalResults['totals']['latencyMs']): string {
  return latency ? `${formatSeconds(latency.p50)} / ${formatSeconds(latency.p95)}` : 'n/a';
}

/** `+0.122`, `−2`, or "same". The parts are rounded as they are shown, so the column adds up for a reader. */
function signed(from: number, to: number, digits: number, format: (value: number) => string): string {
  const difference = Number((Number(to.toFixed(digits)) - Number(from.toFixed(digits))).toFixed(digits));
  if (difference === 0) return 'same';
  return `${difference > 0 ? '+' : MINUS}${format(Math.abs(difference))}`;
}

export function rateDifference(from: number | null, to: number | null): string {
  return from === null || to === null ? 'n/a' : signed(from, to, RATE_DIGITS, (value) => value.toFixed(RATE_DIGITS));
}

export function countDifference(from: number, to: number): string {
  return signed(from, to, 0, formatNumber);
}

export function usdDifference(from: number | null, to: number | null): string {
  return from === null || to === null ? 'n/a' : signed(from, to, 2, (value) => usdFormat.format(value));
}

export function latencyDifference(
  from: PublishedEvalResults['totals']['latencyMs'],
  to: PublishedEvalResults['totals']['latencyMs'],
): string {
  if (!from || !to) return 'n/a';
  const seconds = (a: number, b: number) => signed(a / 1000, b / 1000, 1, (value) => `${value.toFixed(1)} s`);
  return `${seconds(from.p50, to.p50)} / ${seconds(from.p95, to.p95)}`;
}

const STOPPED: Readonly<Record<string, string>> = {
  step_limit: 'stopped at the step limit',
  tool_call_limit: 'stopped at the tool-call limit',
  token_limit: 'stopped at the token limit',
  time_limit: 'stopped at the time limit',
  no_tool_call: 'ended without finishing',
};

/** What came out of a case, in words: the numbers beside it say how many, this says whether that is good. */
export function caseOutcome(result: EvalCaseResult): string {
  if (result.status === 'skipped') return `Not run (${result.skipReason ?? 'unknown reason'})`;
  if (result.status === 'error') return `Review failed (${result.errorCode ?? 'unknown error'})`;
  const parts = [
    result.clean ? null : result.fn === 0 ? `Found ${result.tp === 1 ? 'it' : `all ${result.tp}`}` : `Missed ${result.fn} of ${result.expected.length}`,
    result.fp > 0 ? `${result.fp} false ${result.fp === 1 ? 'positive' : 'positives'}` : result.clean ? 'No false positives' : null,
    result.stopReason && result.stopReason !== 'finished' ? (STOPPED[result.stopReason] ?? result.stopReason) : null,
  ].filter((part) => part !== null);
  return parts.join(', ');
}
