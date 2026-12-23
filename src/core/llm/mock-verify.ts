/**
 * The Mock provider's verifier (DECISIONS P4-plan-10): with no AI key, a deterministic, simulated check of one
 * finding that re-runs the Mock's pattern heuristics on the cited lines of the excerpt it was shown.
 *
 * It reads the request the way a model would see it, and only from inside the fences built by
 * agent/verify-protocol.ts: the finding JSON from `<untrusted_finding>` and the numbered excerpt from the
 * `<untrusted_code path=".." lines="..">` fence after it (in the latest user message that has a finding fence, so a
 * repair turn changes nothing). Every verifier fence tag is neutralised in every fenced body, so code or finding text
 * cannot fake a fence. The finding is kept when a heuristic rule of a category compatible with the finding's
 * (`categoriesCompatible`, the eval and merge rule) matches a cited line `[line, endLine ?? line]` of the excerpt that
 * is not only a comment; otherwise it is dropped. Rules apply for the language of the excerpt's path.
 *
 * Everything it returns is simulated pattern matching, never a real AI check: every reason starts with
 * `MOCK_VERDICT_PREFIX`. Pure and deterministic. mock.ts injects its rule matcher, so there is no import cycle.
 *
 * The Mock prover (`mockProverResponse`, same decision) always declines a `sandbox_plan` request: a made-up test or
 * test output would be a fabricated result even if labelled, so the Mock never writes a sandbox test and no sandbox
 * runs for a Mock proof.
 */
import { UNTRUSTED_FINDING_TAG, type FindingVerdict } from "../agent/verify-protocol";
import { categoriesCompatible } from "../evals/rules";
import { FINDING_CATEGORIES, type FindingCategory } from "../review/schema";
import type { SandboxPlan } from "../sandbox/protocol";
import { languageFromPath } from "../source/paths";
import { UNTRUSTED_CODE_TAG } from "../untrusted";
import { estimateTokens, MOCK_MODEL, serializeRequest } from "./mock-agent";
import type { ChatRequest, ChatResponse } from "./types";

/** How every Mock verifier reason starts, so surfaces and readers see the check is simulated. */
export const MOCK_VERDICT_PREFIX = "Simulated check (Mock provider, pattern heuristics):";

/** The categories of the Mock's heuristic rules that match `line` for `language` (undefined = unknown language). */
export type MockRuleMatcher = (line: string, language: string | undefined) => readonly FindingCategory[];

export interface MockVerifierDeps {
  matchesRule: MockRuleMatcher;
}

/** Comment starts that make a line "only a comment" (checked after trimming). */
const COMMENT_PREFIXES = ["//", "#", "/*", "*", "--", "<!--"] as const;

/** Whether `line`, trimmed, starts with a comment marker (so any pattern on it is in a comment). */
export function isCommentOnlyLine(line: string): boolean {
  const trimmed = line.trim();
  return COMMENT_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

/**
 * The Mock provider's answer to a verifier request (`responseFormat.name === FINDING_VERDICT_FORMAT`): a JSON
 * `finding_verdict` text with a usage estimate. Pure and deterministic (no clock, no randomness, no state).
 */
export function mockVerifierResponse(req: ChatRequest, deps: MockVerifierDeps): ChatResponse {
  const verdict = judge(req, deps);
  const text = JSON.stringify(verdict);
  return {
    message: { role: "assistant", content: [{ type: "text", text }] },
    text,
    toolCalls: [],
    stopReason: "end_turn",
    usage: { inputTokens: estimateTokens(serializeRequest(req)), outputTokens: estimateTokens(text) },
    model: MOCK_MODEL,
  };
}

/** The reason of the Mock prover's decline: it is simulated and never writes a sandbox test. */
export const MOCK_PROVER_DECLINE_REASON = "Simulated: the Mock provider does not write sandbox tests.";

/**
 * The Mock provider's answer to a prover request (`responseFormat.name === SANDBOX_PLAN_FORMAT`): always the same
 * declined `sandbox_plan` (`testable: false`, `MOCK_PROVER_DECLINE_REASON`, no test, no edits), whatever the request
 * says, with a usage estimate. Pure and deterministic.
 */
export function mockProverResponse(req: ChatRequest): ChatResponse {
  const plan: SandboxPlan = {
    testable: false,
    reason: MOCK_PROVER_DECLINE_REASON,
    testPath: null,
    testCode: null,
    edits: [],
  };
  const text = JSON.stringify(plan);
  return {
    message: { role: "assistant", content: [{ type: "text", text }] },
    text,
    toolCalls: [],
    stopReason: "end_turn",
    usage: { inputTokens: estimateTokens(serializeRequest(req)), outputTokens: estimateTokens(text) },
    model: MOCK_MODEL,
  };
}

function judge(req: ChatRequest, deps: MockVerifierDeps): FindingVerdict {
  const parsed = readRequest(req);
  if (!parsed) {
    return dropped("the request held no readable finding and code excerpt, so the finding is dropped.");
  }
  const { finding, path, lines } = parsed;
  const start = finding.line;
  const end = Math.max(finding.line, finding.endLine ?? finding.line);
  const cited = lines.filter((entry) => entry.lineNumber >= start && entry.lineNumber <= end);
  const where = start === end ? `line ${start}` : `lines ${start}-${end}`;
  if (cited.length === 0) {
    const verb = start === end ? "is" : "are";
    return dropped(`the cited ${where} ${verb} not in the code excerpt, so the finding is dropped.`);
  }

  const language = path === undefined ? undefined : (languageFromPath(path) ?? undefined);
  let commentMatch: number | null = null;
  for (const { lineNumber, text } of cited) {
    const compatible = deps
      .matchesRule(text, language)
      .find((category) => categoriesCompatible(category, finding.category));
    if (compatible === undefined) continue;
    if (isCommentOnlyLine(text)) {
      commentMatch ??= lineNumber;
      continue;
    }
    return {
      decision: "kept",
      reason: `${MOCK_VERDICT_PREFIX} line ${lineNumber} matches a ${label(compatible)} pattern compatible with the reported ${label(finding.category)} issue, so the finding is kept.`,
    };
  }
  if (commentMatch !== null) {
    return dropped(
      `the only matching pattern on the cited ${where} is in a comment on line ${commentMatch}, so the finding is dropped.`,
    );
  }
  return dropped(
    `no pattern compatible with a ${label(finding.category)} issue matches the code on ${where}, so the finding is dropped.`,
  );
}

function dropped(rest: string): FindingVerdict {
  return { decision: "dropped", reason: `${MOCK_VERDICT_PREFIX} ${rest}` };
}

function label(category: FindingCategory): string {
  return category.replace(/_/g, " ");
}

// ---------------------------------------------------------------------------------------------------------------
// Request parsing (format: agent/verify-protocol.ts `buildVerifierUserPrompt`, untrusted.ts `fenceUntrusted`)
// ---------------------------------------------------------------------------------------------------------------

interface CitedFinding {
  category: FindingCategory;
  line: number;
  endLine: number | null;
}

interface ParsedRequest {
  finding: CitedFinding;
  /** The excerpt's `path` attribute, unescaped (undefined when absent). */
  path: string | undefined;
  /** The excerpt's numbered lines, in order. */
  lines: { lineNumber: number; text: string }[];
}

interface Fence {
  attrs: ReadonlyMap<string, string>;
  body: string;
  /** Index just after the closing tag. */
  end: number;
}

const ATTR_PATTERN = /([A-Za-z_][A-Za-z0-9_-]*)="([^"]*)"/g;
const ENTITIES: Readonly<Record<string, string>> = { amp: "&", quot: '"', lt: "<", gt: ">" };

/** The finding and excerpt of the latest user message that has a finding fence followed by a code fence. */
function readRequest(req: ChatRequest): ParsedRequest | null {
  const texts = req.messages
    .filter((message) => message.role === "user")
    .map((message) =>
      typeof message.content === "string"
        ? message.content
        : message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n"),
    );
  for (let i = texts.length - 1; i >= 0; i--) {
    const findingFence = readFence(texts[i], UNTRUSTED_FINDING_TAG, 0);
    if (!findingFence) continue;
    const finding = parseFinding(findingFence.body);
    const codeFence = readFence(texts[i], UNTRUSTED_CODE_TAG, findingFence.end);
    if (!finding || !codeFence) return null;
    return { finding, path: codeFence.attrs.get("path"), lines: numberedLines(codeFence.body) };
  }
  return null;
}

/**
 * The first `<tag ...>` fence at or after `from`, as `fenceUntrusted` writes it (single-space separated, double-quoted,
 * escaped attributes; content between "\n" after the opening tag and "\n" before the closing tag).
 */
function readFence(text: string, tag: string, from: number): Fence | null {
  const open = new RegExp(`<${tag}((?: [A-Za-z_][A-Za-z0-9_-]*="[^"]*")*)>\\n`, "g");
  open.lastIndex = from;
  const match = open.exec(text);
  if (!match) return null;
  const bodyStart = match.index + match[0].length;
  const closeTag = `\n</${tag}>`;
  const close = text.indexOf(closeTag, bodyStart);
  if (close === -1) return null;
  const attrs = new Map<string, string>();
  for (const [, name, value] of match[1].matchAll(ATTR_PATTERN)) attrs.set(name, unescapeAttr(value));
  return { attrs, body: text.slice(bodyStart, close), end: close + closeTag.length };
}

/** Reverses `escapeAttr`'s entities in one pass. */
function unescapeAttr(value: string): string {
  return value.replace(/&(amp|quot|lt|gt);/g, (_entity, name: string) => ENTITIES[name]);
}

function isLineNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

/** The category and cited lines of the finding JSON, or null when they are missing or invalid. */
function parseFinding(body: string): CitedFinding | null {
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null) return null;
  const { category, line, endLine } = data as Record<string, unknown>;
  if (!FINDING_CATEGORIES.includes(category as FindingCategory) || !isLineNumber(line)) return null;
  return { category: category as FindingCategory, line, endLine: isLineNumber(endLine) ? endLine : null };
}

/** Excerpt lines in `read_file` gutter style: the line number right-aligned, a TAB, then the line's text. */
function numberedLines(body: string): { lineNumber: number; text: string }[] {
  const lines: { lineNumber: number; text: string }[] = [];
  if (body === "") return lines;
  for (const line of body.split("\n")) {
    const tab = line.indexOf("\t");
    const lineNumber = tab > 0 ? line.slice(0, tab).trim() : "";
    if (!/^\d+$/.test(lineNumber)) continue;
    lines.push({ lineNumber: Number(lineNumber), text: line.slice(tab + 1) });
  }
  return lines;
}
