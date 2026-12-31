/**
 * Every text format the UI shares: one copy each of locations, durations, token usage, plurals, provider names, dates
 * and the stop-reason sentence. Pure, client-safe and locale-fixed (`en-US` numbers, `en-GB` dates in UTC), so server
 * and browser always render the same text.
 */
import type { ProviderId, TokenUsage } from '@/core/llm/types';

const numberFormat = new Intl.NumberFormat('en-US');
const costFormat = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const dateFormat = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' });
const dateTimeFormat = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });

/** `12,345`. */
export function formatNumber(value: number): string {
  return numberFormat.format(value);
}

/** `1 finding`, `2 findings`; pass `plural` for words that do not just add an "s" (`pluralise(2, 'match', 'matches')`). */
export function pluralise(count: number, noun: string, plural = `${noun}s`): string {
  return `${numberFormat.format(count)} ${count === 1 ? noun : plural}`;
}

/** A lower-case word on its own: not `src/config.js`, `config.js`, `parseId` or `db.query`. */
const PLAIN_WORD = /^[a-z]+(?:['’-][a-z]+)*(?=[\s,;:)]|[.!?](?:\s|$)|$)/;

/**
 * First letter in upper case, for text that starts a sentence after its label was removed. The text can be a model's, so
 * a path or a name from the code at its start stays as it is written.
 */
export function capitalise(text: string): string {
  return PLAIN_WORD.test(text) ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

/** A model's text as one sentence between others: a capital where a word starts it, and an end. */
export function asSentence(text: string): string {
  const trimmed = text.trim();
  return capitalise(/[.!?…)]$/.test(trimmed) ? trimmed : `${trimmed}.`);
}

/** Who reported a finding in a multi-agent run. */
export function reportedBy(agentLabel: string): string {
  return `Reported by the ${agentLabel.toLowerCase()} specialist.`;
}

/* ---- Locations ---------------------------------------------------------------------------------------------------- */

/** `src/a.ts`, `src/a.ts:12` or `src/a.ts:12-20`. */
export function formatLocation(file: string, line: number | null, endLine: number | null): string {
  if (line === null) return file;
  return endLine !== null && endLine > line ? `${file}:${line}-${endLine}` : `${file}:${line}`;
}

/** The last segment of a path: `auth.js` for `src/middleware/auth.js`. */
export function fileName(path: string): string {
  return path.split('/').findLast((segment) => segment !== '') ?? path;
}

/** The short location of a list row: `auth.js:23`, or `config.js` without a line. */
export function formatShortLocation(file: string, line: number | null): string {
  return formatLocation(fileName(file), line, null);
}

/** `Line 3`, or `Lines 3–7` for a multi-line range. */
export function formatLines(line: number, endLine: number | null): string {
  return endLine !== null && endLine > line ? `Lines ${line}–${endLine}` : `Line ${line}`;
}

/* ---- Time --------------------------------------------------------------------------------------------------------- */

/** A duration for people: `850 ms`, `2.3 s`, `1m 1s`; `n/a` for a value that is not a finite, non-negative number. */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return 'n/a';
  if (ms < 1_000) return `${Math.round(ms)} ms`;
  const seconds = ms / 1_000;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}m ${whole % 60}s`;
}

/** A running clock: `0:42`, `12:05`, `1:02:03`. */
export function formatElapsed(seconds: number): string {
  const whole = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const pad = (value: number) => String(value).padStart(2, '0');
  const hours = Math.floor(whole / 3_600);
  const minutes = Math.floor((whole % 3_600) / 60);
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(whole % 60)}` : `${minutes}:${pad(whole % 60)}`;
}

function formatIso(format: Intl.DateTimeFormat, iso: string): string | null {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : format.format(date);
}

/** `23 Dec 2026`, in UTC. An unreadable date comes back as it was. */
export function formatDate(iso: string): string {
  return formatIso(dateFormat, iso) ?? iso;
}

/** `20 Dec 2026, 09:30 UTC`. An unreadable date comes back as it was. */
export function formatDateTime(iso: string): string {
  const text = formatIso(dateTimeFormat, iso);
  return text === null ? iso : `${text} UTC`;
}

/* ---- Runs --------------------------------------------------------------------------------------------------------- */

export const PROVIDER_NAMES: Readonly<Record<ProviderId, string>> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  mock: 'Mock provider',
};

/** `12,345 in, 678 out`, plus the cached tokens when there are any. */
export function formatUsage(usage: TokenUsage): string {
  const parts = [
    `${numberFormat.format(usage.inputTokens)} in`,
    `${numberFormat.format(usage.outputTokens)} out`,
  ];
  const cached = (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0);
  if (cached > 0) parts.push(`${numberFormat.format(cached)} cache`);
  return parts.join(', ');
}

/** `About $0.04`, or `Under $0.01`. An estimate from the tokens: what the provider charges can differ. */
export function formatCost(usd: number): string {
  return usd < 0.01 ? 'Under $0.01' : `About ${costFormat.format(usd)}`;
}

/** The summary core writes for a multi-agent run, with its four counts. */
const COUNTED_SUMMARY =
  /^((?:Simulated m|M)ulti-agent review: \d+ specialists? reported \d+ findings?); (\d+ merged as (?:a duplicate|duplicates)); the verifier kept (\d+) and dropped (\d+)\.$/;

/** A run's summary for the page. The counted one leaves out what did not happen ("0 merged as duplicates"). */
export function summaryText(summary: string): string {
  const counted = COUNTED_SUMMARY.exec(summary.trim());
  if (counted === null) return summary.trim();
  const [, lead, merged, kept, dropped] = counted;
  const verdicts = [kept !== '0' && `kept ${kept}`, dropped !== '0' && `dropped ${dropped}`].filter(Boolean);
  return `${[
    lead,
    !merged.startsWith('0 ') && merged,
    verdicts.length > 0 && `the verifier ${verdicts.join(' and ')}`,
  ]
    .filter(Boolean)
    .join('; ')}.`;
}

/** The word for an overall score: 8 and up is Excellent, 5 and up Good. */
export function scoreBand(score: number): 'Excellent' | 'Good' | 'Needs improvement' {
  if (score >= 8) return 'Excellent';
  if (score >= 5) return 'Good';
  return 'Needs improvement';
}

const LIMIT_NAMES: Readonly<Record<string, string>> = {
  step_limit: 'step limit',
  tool_call_limit: 'tool-call limit',
  token_limit: 'token limit',
  time_limit: 'time limit',
};

/** Why a run stopped before it was finished, as a sentence; null when it finished normally (or did not say). */
export function stopReasonNote(reason: string | undefined): string | null {
  if (reason === undefined || reason === 'finished') return null;
  if (reason === 'no_tool_call') {
    return 'Stopped early: the model replied without calling a tool, so the review may be incomplete.';
  }
  const limit = Object.hasOwn(LIMIT_NAMES, reason) ? LIMIT_NAMES[reason] : undefined;
  if (limit) {
    return `Stopped early: the ${limit} was reached, so the review may be incomplete. Findings reported before the limit are kept.`;
  }
  return `Stopped early (${reason}), so the review may be incomplete.`;
}
