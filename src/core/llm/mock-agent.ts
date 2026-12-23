/**
 * The Mock provider's default agent policy: with no AI key, a deterministic, simulated agent run that drives the real
 * agent tools, so the zero-key demo, tests and CI produce a genuine event stream through the real runner:
 *
 *   1. `get_pr_diff` when offered, else `list_files { path: null }`;
 *   2. `read_file` (whole file) for up to 3 reviewable files in one turn: changed and not removed (diff order), or
 *      the first by path from the listing, with a language `languageFromPath` knows;
 *   3. one turn of `report_finding` calls from the injected heuristic review of each file read (at most 5, the most
 *      severe first, reported in file and line order), with lines mapped to the file's own 1-based lines;
 *   4. `finish` with a summary starting "Simulated review (Mock provider, ...)" and the mock score rule.
 *
 * Specialists (P4): when the system prompt's `## Focus` section has a `Use categories: ...` line (agent/specialists.ts)
 * naming known finding categories, step 3 reports only findings in those categories or of critical severity (the
 * prompt's "outside this focus only when critical"), with the same cap, order and line mapping, and the `finish`
 * summary names the focus. Without such a line every response is exactly the single-agent policy's.
 *
 * A step with nothing to do falls through to the next one (no reviewable files -> no reads -> `finish`), and a tool
 * that is not offered is never called. Error tool results are tolerated: that file or step is skipped.
 *
 * Stateless: the next action is derived from the request history only (tool calls in assistant messages and the tool
 * results answering them), so identical requests give byte-identical responses; call ids are `mock_<turn>_<i>`, or
 * `mock_<focus>_<turn>_<i>` for a specialist (`<focus>` = its focus categories joined by `-`), so parallel specialist
 * loops in one run never share a call id (real providers' ids are unique too).
 *
 * Tool output is parsed using the formats in ARCHITECTURE.md (built by agent/tools.ts). Repository data is only taken
 * from inside `<untrusted_content>` fences: `fenceUntrusted` neutralises fence tags embedded in that data, so file
 * contents cannot fake a fence, and attribute values are unescaped here.
 *
 * Everything this module returns is simulated pattern matching, never a real AI review, and says so.
 *
 * This module is the leaf for the primitives mock.ts shares with it (model id, token estimate, request text, summary
 * prefix), and mock.ts injects `buildReview`, so there is no import cycle.
 */
import { scoreFromFindings } from "../agent/findings";
import { FOCUS_CATEGORIES_LABEL } from "../agent/specialists";
import type { Finding, FindingCategory, ReviewResult, Severity } from "../review/schema";
import { FINDING_CATEGORIES, SEVERITIES } from "../review/schema";
import { languageFromPath } from "../source/paths";
import { UNTRUSTED_CONTENT_TAG } from "../untrusted";
import type { ChatRequest, ChatResponse, Message, ToolCall } from "./types";

export const MOCK_MODEL = "mock-1";

/** How every Mock review summary starts (snippet and agent mode), so surfaces and readers see it is simulated. */
export const MOCK_SUMMARY_PREFIX = "Simulated review (Mock provider, pattern heuristics only; not a real AI review):";

/** Most files the Mock agent reads (in one turn). */
export const MOCK_AGENT_MAX_READS = 3;

/** Most findings the Mock agent reports (in one turn). */
export const MOCK_AGENT_MAX_FINDINGS = 5;

/** Deterministic token estimate used for mock usage: one token per 4 characters, rounded up. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** The request's text (system prompt, message texts, tool results and tool calls), for mock usage estimates. */
export function serializeRequest(req: ChatRequest): string {
  const parts: string[] = [req.system ?? ""];
  for (const message of req.messages) {
    if (typeof message.content === "string") {
      parts.push(message.content);
      continue;
    }
    for (const part of message.content) {
      if (part.type === "text") parts.push(part.text);
      else if (part.type === "tool_result") parts.push(part.content);
      else parts.push(JSON.stringify(part.call));
    }
  }
  return parts.join("\n");
}

/** The heuristic review the policy reports from (mock.ts passes `buildMockReview`). */
export type MockReviewBuilder = (code: string, language?: string) => Pick<ReviewResult, "findings">;

export interface MockAgentDeps {
  buildReview: MockReviewBuilder;
}

/**
 * The Mock provider's next agent turn for `req`: a `tool_use` response whose calls follow the policy above. Pure and
 * deterministic (no clock, no randomness, no state between calls).
 */
export function mockAgentResponse(req: ChatRequest, deps: MockAgentDeps): ChatResponse {
  const { turns, exchanges } = readHistory(req.messages);
  const turn = turns + 1;
  const focus = mockFocusCategories(req.system);
  const idPrefix = mockCallIdPrefix(focus);
  const calls: ToolCall[] = nextActions(req, exchanges, focus, deps).map((action, index) => ({
    id: `${idPrefix}${turn}_${index + 1}`,
    name: action.name,
    input: action.input,
  }));
  return {
    message: { role: "assistant", content: calls.map((call) => ({ type: "tool_call" as const, call })) },
    text: "",
    toolCalls: calls,
    stopReason: "tool_use",
    usage: { inputTokens: estimateTokens(serializeRequest(req)), outputTokens: estimateTokens(JSON.stringify(calls)) },
    model: MOCK_MODEL,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Focus (P4 specialists)
// ---------------------------------------------------------------------------------------------------------------

/** The heading of the specialist section `buildAgentSystemPrompt` (agent/prompt.ts) writes for a `focus`. */
const FOCUS_HEADING = "## Focus";

/**
 * The focus categories of a specialist request: the known finding categories (deduplicated, in line order) named on
 * the first `Use categories: ...` line inside the system prompt's `## Focus` section, which runs to the next `## `
 * heading. Null (no focus) without that section or line, or when the line names no known category. The system prompt
 * is core-written (it holds no untrusted text), so the line can only come from a specialist's `focus`.
 */
export function mockFocusCategories(system: string | undefined): FindingCategory[] | null {
  if (!system) return null;
  const lines = system.split("\n");
  const start = lines.indexOf(FOCUS_HEADING);
  if (start === -1) return null;
  for (let index = start + 1; index < lines.length && !lines[index].startsWith("## "); index++) {
    const at = lines[index].indexOf(FOCUS_CATEGORIES_LABEL);
    if (at === -1) continue;
    const names = lines[index]
      .slice(at + FOCUS_CATEGORIES_LABEL.length)
      .replace(/\.\s*$/, "")
      .split(",")
      .map((name) => name.trim());
    const known: FindingCategory[] = [];
    for (const name of names) {
      const category = FINDING_CATEGORIES.find((value) => value === name);
      if (category && !known.includes(category)) known.push(category);
    }
    return known.length > 0 ? known : null;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------------------------------------------

/** A tool call from the history and the tool result answering it (null when none was sent). */
interface Exchange {
  call: ToolCall;
  result: { content: string; isError: boolean } | null;
}

/** Counts assistant turns and pairs every tool call with its result (by call id). */
function readHistory(messages: readonly Message[]): { turns: number; exchanges: Exchange[] } {
  const exchanges: Exchange[] = [];
  const byId = new Map<string, Exchange>();
  let turns = 0;
  for (const message of messages) {
    if (message.role === "assistant") {
      turns += 1;
      for (const part of message.content) {
        if (part.type !== "tool_call") continue;
        const exchange: Exchange = { call: part.call, result: null };
        exchanges.push(exchange);
        byId.set(part.call.id, exchange);
      }
      continue;
    }
    if (typeof message.content === "string") continue;
    for (const part of message.content) {
      if (part.type !== "tool_result") continue;
      const exchange = byId.get(part.callId);
      if (exchange && exchange.result === null) {
        exchange.result = { content: part.content, isError: part.isError === true };
      }
    }
  }
  return { turns, exchanges };
}

/** Successful results of the history's calls to `names`, in call order. */
function successfulResults(
  exchanges: readonly Exchange[],
  names: readonly string[],
): { name: string; content: string }[] {
  return exchanges.flatMap((exchange) =>
    names.includes(exchange.call.name) && exchange.result && !exchange.result.isError
      ? [{ name: exchange.call.name, content: exchange.result.content }]
      : [],
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Policy
// ---------------------------------------------------------------------------------------------------------------

type Action = { name: string; input: unknown };

/** Policy step reached by each tool; the next action belongs to a later step. */
const STEP_OF_TOOL: ReadonlyMap<string, number> = new Map([
  ["get_pr_diff", 1],
  ["list_files", 1],
  ["read_file", 2],
  ["report_finding", 3],
  ["finish", 4],
]);

/** The focus categories of a specialist request (`mockFocusCategories`); null = no focus. */
type Focus = readonly FindingCategory[] | null;

/**
 * Start of every call id: `mock_` without a focus (the single-agent ids, unchanged), `mock_<focus>_` for a specialist
 * (its categories joined by `-`; the roster's category sets are distinct), so `callId` alone names one call per run.
 */
function mockCallIdPrefix(focus: Focus): string {
  return focus ? `mock_${focus.join("-")}_` : "mock_";
}

function nextActions(req: ChatRequest, exchanges: readonly Exchange[], focus: Focus, deps: MockAgentDeps): Action[] {
  const offered = new Set((req.tools ?? []).map((tool) => tool.name));
  const reached = exchanges.reduce((step, exchange) => Math.max(step, STEP_OF_TOOL.get(exchange.call.name) ?? 0), 0);

  if (reached < 1) {
    if (offered.has("get_pr_diff")) return [{ name: "get_pr_diff", input: {} }];
    if (offered.has("list_files")) return [{ name: "list_files", input: { path: null } }];
  }
  if (reached < 2 && offered.has("read_file")) {
    const paths = filesToRead(exchanges);
    if (paths.length > 0) {
      return paths.map((path) => ({ name: "read_file", input: { path, startLine: null, endLine: null } }));
    }
  }
  if (reached < 3 && offered.has("report_finding")) {
    const findings = findingsToReport(exchanges, focus, deps.buildReview);
    if (findings.length > 0) return findings.map((finding) => ({ name: "report_finding", input: finding }));
  }
  return [{ name: "finish", input: finishInput(exchanges, focus) }];
}

/** Step 2: up to 3 reviewable paths, changed files (not removed, diff order) first, then listed files by path. */
function filesToRead(exchanges: readonly Exchange[]): string[] {
  const changed: string[] = [];
  const listed: string[] = [];
  for (const { name, content } of successfulResults(exchanges, ["get_pr_diff", "list_files"])) {
    if (name === "get_pr_diff") {
      for (const fence of parseFences(content, "diff")) {
        const path = fence.attrs.get("path");
        if (path !== undefined && fence.attrs.get("status") !== "removed") changed.push(path);
      }
    } else {
      for (const fence of parseFences(content, "file_list")) {
        for (const line of fence.lines) {
          const tab = line.lastIndexOf("\t");
          if (tab > 0) listed.push(line.slice(0, tab));
        }
      }
    }
  }
  listed.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const picked: string[] = [];
  for (const path of [...changed, ...listed]) {
    if (picked.length >= MOCK_AGENT_MAX_READS) break;
    if (!picked.includes(path) && languageFromPath(path) !== null) picked.push(path);
  }
  return picked;
}

/** A file as `read_file` returned it: its path and the lines shown, each with its 1-based line number. */
interface ReadFile {
  path: string;
  lineNumbers: number[];
  texts: string[];
}

/** Every file successfully read, once per path, in call order. */
function filesRead(exchanges: readonly Exchange[]): ReadFile[] {
  const files: ReadFile[] = [];
  for (const { content } of successfulResults(exchanges, ["read_file"])) {
    const fence = parseFences(content, "file")[0];
    const path = fence?.attrs.get("path");
    if (!fence || path === undefined || files.some((file) => file.path === path)) continue;
    const file: ReadFile = { path, lineNumbers: [], texts: [] };
    for (const line of fence.lines) {
      // Each line is the 1-based line number right-aligned in a gutter, a TAB, then the file's text.
      const tab = line.indexOf("\t");
      const lineNumber = tab > 0 ? line.slice(0, tab).trim() : "";
      if (!/^\d+$/.test(lineNumber)) continue;
      file.lineNumbers.push(Number(lineNumber));
      file.texts.push(line.slice(tab + 1));
    }
    files.push(file);
  }
  return files;
}

const SEVERITY_RANK: Readonly<Record<Severity, number>> = { critical: 0, warning: 1, info: 2 };

/**
 * Step 3: the heuristic findings of every file read, with `file` set and lines mapped to the file's lines; with a
 * focus, only those in a focus category or of critical severity. When there are more than 5, the most severe are kept
 * (ties: earlier file, then earlier line); they are reported in file and line order.
 */
function findingsToReport(exchanges: readonly Exchange[], focus: Focus, buildReview: MockReviewBuilder): Finding[] {
  const candidates: Finding[] = [];
  for (const file of filesRead(exchanges)) {
    const review = buildReview(file.texts.join("\n"), languageFromPath(file.path) ?? undefined);
    for (const finding of review.findings) {
      if (focus && !focus.includes(finding.category) && finding.severity !== "critical") continue;
      const line = finding.line === null ? undefined : file.lineNumbers[finding.line - 1];
      if (line === undefined) continue;
      const endLine = finding.endLine === null ? null : (file.lineNumbers[finding.endLine - 1] ?? null);
      candidates.push({
        ...finding,
        file: file.path,
        line,
        endLine: endLine !== null && endLine > line ? endLine : null,
      });
    }
  }
  return candidates
    .map((finding, order) => ({ finding, order }))
    .sort((a, b) => SEVERITY_RANK[a.finding.severity] - SEVERITY_RANK[b.finding.severity] || a.order - b.order)
    .slice(0, MOCK_AGENT_MAX_FINDINGS)
    .sort((a, b) => a.order - b.order)
    .map(({ finding }) => finding);
}

/** Step 4: the simulated summary and the mock score of the findings the tool accepted. */
function finishInput(exchanges: readonly Exchange[], focus: Focus): { summary: string; overallScore: number } {
  const accepted: { severity: Severity }[] = [];
  for (const exchange of exchanges) {
    if (exchange.call.name !== "report_finding" || !exchange.result || exchange.result.isError) continue;
    const severity = severityOf(exchange.call.input);
    if (severity) accepted.push({ severity });
  }
  return {
    summary: finishSummary(accepted, filesRead(exchanges).length, focus),
    overallScore: scoreFromFindings(accepted),
  };
}

function severityOf(input: unknown): Severity | null {
  if (typeof input !== "object" || input === null) return null;
  const severity = (input as { severity?: unknown }).severity;
  return SEVERITIES.find((value) => value === severity) ?? null;
}

/** The `finish` summary; with a focus, "specialist focus: <categories> (...);" follows the prefix. */
function finishSummary(findings: readonly { severity: Severity }[], fileCount: number, focus: Focus): string {
  const prefix = focus
    ? `${MOCK_SUMMARY_PREFIX} specialist focus: ${focus.join(", ")} (other categories only when critical);`
    : MOCK_SUMMARY_PREFIX;
  if (fileCount === 0) return `${prefix} no reviewable source files were found, so no code was checked.`;
  const files = plural(fileCount, "file");
  if (findings.length === 0) return `${prefix} read ${files}; no common problem patterns were detected.`;
  const count = (severity: Severity) => findings.filter((finding) => finding.severity === severity).length;
  const breakdown = `${count("critical")} critical, ${count("warning")} warning, ${count("info")} info`;
  return `${prefix} read ${files}; ${plural(findings.length, "potential issue")} reported (${breakdown}).`;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Fence parsing (format: untrusted.ts `fenceUntrusted`)
// ---------------------------------------------------------------------------------------------------------------

interface Fence {
  /** Attribute values, unescaped. */
  attrs: ReadonlyMap<string, string>;
  /** Body lines (none for an empty body). */
  lines: string[];
}

/** An opening fence tag as `fenceUntrusted` writes it: single-space separated, double-quoted, escaped attributes. */
const FENCE_OPEN_PATTERN = `<${UNTRUSTED_CONTENT_TAG}((?: [A-Za-z_][A-Za-z0-9_-]*="[^"]*")*)>\\n`;
const FENCE_CLOSE = `\n</${UNTRUSTED_CONTENT_TAG}>`;
const ATTR_PATTERN = /([A-Za-z_][A-Za-z0-9_-]*)="([^"]*)"/g;
const ENTITIES: Readonly<Record<string, string>> = { amp: "&", quot: '"', lt: "<", gt: ">" };

/**
 * The `<untrusted_content>` fences in a tool result whose `source` attribute is `source`. Fence tags inside a body
 * are neutralised by `fenceUntrusted`, so the first closing tag after an opening one ends its fence.
 */
function parseFences(content: string, source: string): Fence[] {
  const fences: Fence[] = [];
  const open = new RegExp(FENCE_OPEN_PATTERN, "g");
  let match: RegExpExecArray | null;
  while ((match = open.exec(content)) !== null) {
    const bodyStart = match.index + match[0].length;
    const close = content.indexOf(FENCE_CLOSE, bodyStart);
    if (close === -1) break;
    const attrs = new Map<string, string>();
    for (const [, name, value] of match[1].matchAll(ATTR_PATTERN)) attrs.set(name, unescapeAttr(value));
    if (attrs.get("source") === source) {
      const body = content.slice(bodyStart, close);
      fences.push({ attrs, lines: body === "" ? [] : body.split("\n") });
    }
    open.lastIndex = close + FENCE_CLOSE.length;
  }
  return fences;
}

/** Reverses `escapeAttr`'s entities in one pass (CR/LF turned into spaces cannot be restored). */
function unescapeAttr(value: string): string {
  return value.replace(/&(amp|quot|lt|gt);/g, (_entity, name: string) => ENTITIES[name]);
}
