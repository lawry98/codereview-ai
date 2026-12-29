/**
 * The run report (P5-plan-02): the one output shape of every distribution surface (CLI `--json`, MCP
 * `structuredContent`, `get_run`, the GitHub App review), built by `buildRunReport` from a run's event stream only, so
 * a live run, a replayed recording and a saved share link give the same report. `formatRunReportText` is the one
 * plain-text rendering and `failsThreshold` the one `--fail-on` rule.
 *
 * Pure and SDK-free (Zod and the event/finding schemas only). The report carries what the events carry: no source code
 * beyond the findings' own `fixedCode`, no prompts and no secrets (events never hold any); surfaces still redact
 * everything they print, post, return or save.
 */
import { z } from "zod";

import { PROVIDER_IDS } from "../config";
import { formatIssues, InputError } from "../errors";
import {
  DONE_SANDBOX_VALUES,
  isTerminalEvent,
  REVIEW_MODES,
  RUN_STOP_REASONS,
  TokenUsageSchema,
  type ReviewMode,
  type RunEvent,
} from "../events";
import type { ProviderId } from "../llm/types";
import { type FindingWithId, FindingWithIdSchema, SEVERITIES, type Severity } from "../review/schema";
import { findingHeadline } from "../review/title";

/** Version of the `RunReport` shape (`v`). Changes are additive; a breaking change bumps it. */
export const RUN_REPORT_VERSION = 1;

/** `InputError` message of `buildRunReport` for events without a terminal `done`/`error` event. */
export const RUN_NOT_FINISHED_MESSAGE = "The run did not finish.";

/** `InputError` message of `buildRunReport` for events that do not make a valid report. */
export const INVALID_RUN_EVENTS_MESSAGE = "The run's events do not form a valid report.";

/** The line `formatRunReportText` prints for every simulated (Mock) run, and only for those. */
export const SIMULATED_REPORT_LINE = "SIMULATED: Mock provider, pattern heuristics only - not a real AI review.";

/** The `error` of an error run: the run's `error` event payload (fixed, non-secret messages; see `toErrorInfo`). */
export const RunReportErrorSchema = z.strictObject({
  code: z.string().min(1),
  message: z.string(),
  retryable: z.boolean(),
});

/**
 * One run, as every surface reports it. `findings` are the kept findings in event order (reported findings minus
 * those with a `dropped` verdict; equal to the outcome's `result.findings` in both modes) and `droppedCount` the number
 * of distinct dropped findings. A `done` run takes its fields from the `done` event (`mode` absent -> `single-agent`,
 * `sandbox` absent -> null, `costUsd` absent -> null: not known); an `error` run has `error` set,
 * `summary`/`overallScore`/`usage`/`costUsd`/`durationMs`/`stopReason`/`sandbox` null and provider, model and simulated
 * from the caller (`runBy`). A plain strict object (no refinements), so surfaces can `.extend()` it.
 */
export const RunReportSchema = z.strictObject({
  v: z.literal(RUN_REPORT_VERSION),
  runId: z.string().min(1),
  label: z.string(),
  status: z.enum(["done", "error"]),
  provider: z.enum(PROVIDER_IDS).nullable(),
  model: z.string().nullable(),
  simulated: z.boolean(),
  mode: z.enum(REVIEW_MODES),
  summary: z.string().nullable(),
  overallScore: z.number().int().min(1).max(10).nullable(),
  findings: z.array(FindingWithIdSchema),
  droppedCount: z.number().int().nonnegative(),
  usage: TokenUsageSchema.nullable(),
  /** USD at list price; null when it is not known (simulated runs, models without a price, failed runs). */
  costUsd: z.number().finite().nonnegative().nullable(),
  durationMs: z.number().nonnegative().nullable(),
  stopReason: z.enum(RUN_STOP_REASONS).nullable(),
  sandbox: z.enum(DONE_SANDBOX_VALUES).nullable(),
  error: RunReportErrorSchema.nullable(),
});

export type RunReport = z.infer<typeof RunReportSchema>;
export type RunReportStatus = RunReport["status"];
export type RunReportError = z.infer<typeof RunReportErrorSchema>;

/**
 * Who ran the run, as the surface knows it (the configured provider, or a recording's fields). Used only for error
 * runs, whose events carry no provider: a `done` run takes these from its `done` event. `mode` (optional) is the
 * requested review mode, used for an error run whose events do not show it (see `buildRunReport`).
 */
export interface RunReportRunBy {
  provider: ProviderId | null;
  model: string | null;
  simulated: boolean;
  mode?: ReviewMode | null;
}

export interface BuildRunReportOptions {
  /** Display label of what was reviewed (e.g. `o/r#12`, `demo/<slug>`, a directory name). */
  label: string;
  runBy: RunReportRunBy;
}

/**
 * Builds the `RunReport` of one run from its events (live, replayed or stored). The terminal event is the first
 * `done`/`error` event (by contract the only one, and the last); events after it are ignored and `runId` is its run
 * id. Findings are the `finding` events before it, in event order, minus every id with a `dropped` verdict. An error
 * run's `mode` is `multi-agent` when its events show specialists (an `agent` step) or verdicts, else `runBy.mode`, else
 * `single-agent`. Throws `InputError` (`RUN_NOT_FINISHED_MESSAGE`) without a terminal event, and
 * (`INVALID_RUN_EVENTS_MESSAGE`) for events that do not form a valid report (never for validated events). The result
 * always parses with `RunReportSchema` and shares no objects with the events.
 */
export function buildRunReport(events: readonly RunEvent[], options: BuildRunReportOptions): RunReport {
  const end = events.findIndex(isTerminalEvent);
  const terminal = end === -1 ? undefined : events[end];
  if (terminal === undefined || !isTerminalEvent(terminal)) {
    throw new InputError(RUN_NOT_FINISHED_MESSAGE, { issues: [`events: ${RUN_NOT_FINISHED_MESSAGE}`] });
  }
  const body = events.slice(0, end);

  const dropped = new Set<string>();
  for (const event of body) {
    if (event.type === "verdict" && event.decision === "dropped") dropped.add(event.findingId);
  }
  const findings: FindingWithId[] = [];
  for (const event of body) {
    if (event.type === "finding" && !dropped.has(event.finding.id)) findings.push(event.finding);
  }

  const common: Pick<RunReport, "v" | "runId" | "label" | "findings" | "droppedCount"> = {
    v: RUN_REPORT_VERSION,
    runId: terminal.runId,
    label: options.label,
    findings,
    droppedCount: dropped.size,
  };
  const report: RunReport =
    terminal.type === "done"
      ? {
          ...common,
          status: "done",
          provider: terminal.provider,
          model: terminal.model,
          simulated: terminal.simulated,
          mode: terminal.mode ?? "single-agent",
          summary: terminal.summary,
          overallScore: terminal.overallScore,
          usage: terminal.usage,
          costUsd: terminal.costUsd ?? null,
          durationMs: terminal.durationMs,
          stopReason: terminal.stopReason ?? null,
          sandbox: terminal.sandbox ?? null,
          error: null,
        }
      : {
          ...common,
          status: "error",
          provider: options.runBy.provider,
          model: options.runBy.model,
          simulated: options.runBy.simulated,
          mode: showsMultiAgent(body) ? "multi-agent" : (options.runBy.mode ?? "single-agent"),
          summary: null,
          overallScore: null,
          usage: null,
          costUsd: null,
          durationMs: null,
          stopReason: null,
          sandbox: null,
          error: { code: terminal.code, message: terminal.message, retryable: terminal.retryable },
        };

  // Parsing copies every value, so the report never aliases the events' objects.
  const parsed = RunReportSchema.safeParse(report);
  if (!parsed.success) {
    throw new InputError(INVALID_RUN_EVENTS_MESSAGE, { issues: formatIssues(parsed.error.issues) });
  }
  return parsed.data;
}

/** True when the events show a multi-agent run: a specialist step (`agent`) or a merge/verify verdict. */
function showsMultiAgent(events: readonly RunEvent[]): boolean {
  return events.some(
    (event) => event.type === "verdict" || (event.type === "step_started" && event.agent !== undefined),
  );
}

/** Rank of each severity for `--fail-on` (higher is more severe). */
export const SEVERITY_RANK: Readonly<Record<Severity, number>> = Object.freeze({ critical: 3, warning: 2, info: 1 });

/** `--fail-on` levels: `none` never fails; a severity fails when any kept finding is at least that severe. */
export const FAIL_ON_LEVELS = ["none", "info", "warning", "critical"] as const;
export type FailOn = (typeof FAIL_ON_LEVELS)[number];

/** True when `value` is one of `FAIL_ON_LEVELS` (for untrusted flags and arguments). */
export function isFailOn(value: unknown): value is FailOn {
  return FAIL_ON_LEVELS.some((level) => level === value);
}

/**
 * True when the report meets the `failOn` threshold: some kept finding ranks at least `failOn` (`SEVERITY_RANK`).
 * Always false for `none` and for error runs (they have their own exit path). Simulated runs count like any other.
 */
export function failsThreshold(report: RunReport, failOn: FailOn): boolean {
  if (failOn === "none" || report.status === "error") return false;
  const threshold = SEVERITY_RANK[failOn];
  return report.findings.some((finding) => SEVERITY_RANK[finding.severity] >= threshold);
}

/**
 * Renders the report as deterministic plain text (no colour or other terminal control sequences): label and status,
 * the error for error runs, `SIMULATED_REPORT_LINE` iff simulated, provider/model/mode, summary, score `/10`, the cost
 * when it is known, the findings grouped critical -> warning -> info (event order within a group) as `- [severity]
 * category file:line(-endLine) title` with the issue and the suggestion indented below (without a title the issue takes
 * its place), `No findings.` when there are none, and the dropped count when > 0. Every value is flattened to one line with control and bidirectional-override characters removed,
 * since model and file-name text is untrusted and may be printed to a terminal.
 */
export function formatRunReportText(report: RunReport): string {
  const lines: string[] = [`Review: ${oneLine(report.label)}`, `Status: ${report.status}`];
  if (report.error !== null) lines.push(`Error: ${oneLine(report.error.code)} - ${oneLine(report.error.message)}`);
  if (report.simulated) lines.push(SIMULATED_REPORT_LINE);
  const provider = oneLine(report.provider ?? "unknown");
  const model = oneLine(report.model ?? "unknown");
  lines.push(`Provider: ${provider} | Model: ${model} | Mode: ${report.mode}`);
  if (report.summary !== null) lines.push(`Summary: ${oneLine(report.summary)}`);
  if (report.overallScore !== null) lines.push(`Score: ${report.overallScore}/10`);
  if (report.costUsd !== null) lines.push(`Cost: ${formatCost(report.costUsd)} at list price`);

  lines.push("");
  if (report.findings.length === 0) {
    lines.push("No findings.");
  } else {
    lines.push(`Findings (${report.findings.length}):`);
    for (const severity of SEVERITIES) {
      for (const finding of report.findings) {
        if (finding.severity !== severity) continue;
        lines.push(
          `- [${finding.severity}] ${finding.category} ${formatLocation(finding)} ${oneLine(findingHeadline(finding))}`,
        );
        if (finding.title !== undefined) lines.push(`    Issue: ${oneLine(finding.issue)}`);
        lines.push(`    Suggestion: ${oneLine(finding.suggestion)}`);
      }
    }
  }
  if (report.droppedCount > 0) {
    lines.push(`Dropped findings (merged duplicates or not confirmed by the verifier): ${report.droppedCount}`);
  }
  return `${lines.join("\n")}\n`;
}

/** An amount that would read as zero is named as what it is. */
function formatCost(usd: number): string {
  return usd < 0.01 ? "under $0.01" : `about $${usd.toFixed(2)}`;
}

/** `file:line-endLine`, `file:line` or `file`; `(no file)` for a finding without one (snippet reviews). */
function formatLocation(finding: FindingWithId): string {
  const file = finding.file === null ? "(no file)" : oneLine(finding.file);
  if (finding.line === null) return file;
  const range = finding.endLine !== null && finding.endLine > finding.line ? `-${finding.endLine}` : "";
  return `${file}:${finding.line}${range}`;
}

// C0 and C1 control characters (including ESC, so no ANSI sequence survives), DEL, and the bidirectional
// embedding/override/isolate characters that can reorder what a terminal shows.
const UNSAFE_TEXT = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;

/** One line of safe display text: unsafe characters become spaces, whitespace runs collapse, ends are trimmed. */
function oneLine(text: string): string {
  return text.replace(UNSAFE_TEXT, " ").replace(/\s+/g, " ").trim();
}
