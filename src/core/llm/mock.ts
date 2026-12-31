/**
 * Deterministic Mock `LLMProvider`: the zero-secret provider used by tests, CI and the keyless demo.
 *
 * - Scripted mode (`script`): returns the given responses in order, across `chat()` and `stream()` calls.
 *   Function entries are called with the request, so tests can assert on it or build the reply from it.
 * - Default mode (no script), verifier requests (`responseFormat.name` is `FINDING_VERDICT_FORMAT`): the
 *   deterministic Mock verifier of mock-verify.ts (re-runs the pattern heuristics on the cited lines; "Simulated
 *   check ..." reasons).
 * - Default mode (no script), prover requests (`responseFormat.name` is `SANDBOX_PLAN_FORMAT`): the Mock prover of
 *   mock-verify.ts, which always declines ("Simulated: the Mock provider does not write sandbox tests."), so no
 *   fake test or sandbox output exists anywhere.
 * - Default mode (no script), agent requests (`req.tools` includes `finish`): plays the deterministic agent policy
 *   of mock-agent.ts (diff or file list -> read -> report heuristic findings -> finish).
 * - Default mode, any other request: returns a `ReviewResult` JSON computed from the code in the request with simple
 *   pattern heuristics.
 *
 * Same request -> byte-identical response. Summaries state that the review is simulated. Everything this provider
 * returns is simulated (`simulated: true`) and must be labelled that way by surfaces. It never makes network calls.
 */
import { scoreFromFindings } from "../agent/findings";
import { FINDING_VERDICT_FORMAT } from "../agent/verify-protocol";
import type { FindingCategory, LanguageId, ReviewResult, Severity } from "../review/schema";
import { SANDBOX_PLAN_FORMAT } from "../sandbox/protocol";
import {
  estimateTokens,
  MOCK_MODEL,
  MOCK_SUMMARY_PREFIX,
  mockAgentResponse,
  serializeRequest,
} from "./mock-agent";
import { mockProverResponse, mockVerifierResponse } from "./mock-verify";
import type {
  ChatOptions,
  ChatRequest,
  ChatResponse,
  LLMProvider,
  StopReason,
  StreamEvent,
  TokenUsage,
  ToolCall,
} from "./types";

export { estimateTokens, MOCK_MODEL };

export type MockScriptEntry = ChatResponse | ((req: ChatRequest) => ChatResponse);

export interface MockProviderOptions {
  /** Responses returned in order. When set and used up, further calls throw. Omit for heuristic reviews. */
  script?: readonly MockScriptEntry[];
}

export interface MockProvider extends LLMProvider {
  readonly id: "mock";
  readonly simulated: true;
  /** Every request received by `chat()`/`stream()`, in call order (for test assertions). */
  readonly requests: readonly ChatRequest[];
}

export function createMockProvider(options: MockProviderOptions = {}): MockProvider {
  const script = options.script ? [...options.script] : undefined;
  const requests: ChatRequest[] = [];
  let cursor = 0;

  function respond(req: ChatRequest, opts?: ChatOptions): ChatResponse {
    opts?.signal?.throwIfAborted();
    requests.push(req);
    if (!script) {
      if (isVerifierRequest(req)) return mockVerifierResponse(req, { matchesRule: mockRuleCategories });
      if (isProverRequest(req)) return mockProverResponse(req);
      return isAgentRequest(req) ? mockAgentResponse(req, { buildReview: buildMockReview }) : heuristicResponse(req);
    }
    const entry = script[cursor];
    if (entry === undefined) {
      throw new Error(`Mock provider script exhausted: ${script.length} response(s) scripted, call ${cursor + 1} made.`);
    }
    cursor += 1;
    return typeof entry === "function" ? entry(req) : entry;
  }

  return {
    id: "mock",
    model: MOCK_MODEL,
    simulated: true,
    requests,
    async chat(req, opts) {
      return respond(req, opts);
    },
    async *stream(req, opts): AsyncGenerator<StreamEvent> {
      const response = respond(req, opts);
      for (const part of response.message.content) {
        if (part.type === "text") {
          for (const text of splitIntoDeltas(part.text)) {
            opts?.signal?.throwIfAborted();
            yield { type: "text_delta", text };
          }
        } else {
          opts?.signal?.throwIfAborted();
          yield { type: "tool_call", call: part.call };
        }
      }
      yield { type: "response", response };
    },
  };
}

/** Builds a scripted text response (`stopReason` defaults to `end_turn`). */
export function mockTextResponse(
  text: string,
  opts: { stopReason?: StopReason; usage?: TokenUsage; model?: string } = {},
): ChatResponse {
  return {
    message: { role: "assistant", content: text ? [{ type: "text", text }] : [] },
    text,
    toolCalls: [],
    stopReason: opts.stopReason ?? "end_turn",
    usage: opts.usage ?? { inputTokens: 0, outputTokens: estimateTokens(text) },
    model: opts.model ?? MOCK_MODEL,
  };
}

/** Builds a scripted tool-call response (`stopReason: 'tool_use'`), optionally preceded by text. */
export function mockToolCallResponse(
  calls: readonly ToolCall[],
  opts: { text?: string; usage?: TokenUsage; model?: string } = {},
): ChatResponse {
  const text = opts.text ?? "";
  return {
    message: {
      role: "assistant",
      content: [
        ...(text ? [{ type: "text" as const, text }] : []),
        ...calls.map((call) => ({ type: "tool_call" as const, call })),
      ],
    },
    text,
    toolCalls: [...calls],
    stopReason: "tool_use",
    usage: opts.usage ?? { inputTokens: 0, outputTokens: estimateTokens(text + JSON.stringify(calls)) },
    model: opts.model ?? MOCK_MODEL,
  };
}

/** Splits text into word-sized deltas (each keeps its trailing whitespace) that concatenate back to `text`. */
function splitIntoDeltas(text: string): string[] {
  return text ? text.split(/(?<=\s)(?=\S)/) : [];
}

// ---------------------------------------------------------------------------------------------------------
// Default mode: agent policy dispatch and heuristic review
// ---------------------------------------------------------------------------------------------------------

/** Verifier calls ask for the `finding_verdict` structured output (agent/verify-protocol.ts). */
function isVerifierRequest(req: ChatRequest): boolean {
  return req.responseFormat?.name === FINDING_VERDICT_FORMAT;
}

/** Prover calls ask for the `sandbox_plan` structured output (sandbox/protocol.ts). */
function isProverRequest(req: ChatRequest): boolean {
  return req.responseFormat?.name === SANDBOX_PLAN_FORMAT;
}

/** Agent runs offer the agent tools, which always include `finish` (agent/tools.ts). */
function isAgentRequest(req: ChatRequest): boolean {
  return req.tools?.some((tool) => tool.name === "finish") ?? false;
}

function heuristicResponse(req: ChatRequest): ChatResponse {
  const { code, language } = extractCode(req);
  const text = JSON.stringify(buildMockReview(code, language));
  return mockTextResponse(text, {
    usage: { inputTokens: estimateTokens(serializeRequest(req)), outputTokens: estimateTokens(text) },
  });
}

const FENCE_OPEN = "<untrusted_code";
const FENCE_CLOSE = "</untrusted_code>";

/**
 * Finds the code to review: the content of the `<untrusted_code language="..">` fence in the most recent user
 * message that has one (see review/prompt.ts), else the text of the last user message.
 */
function extractCode(req: ChatRequest): { code: string; language?: string } {
  const userTexts = req.messages
    .filter((message) => message.role === "user")
    .map((message) =>
      typeof message.content === "string"
        ? message.content
        : message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n"),
    );

  for (let i = userTexts.length - 1; i >= 0; i--) {
    const text = userTexts[i];
    const open = text.indexOf(FENCE_OPEN);
    if (open === -1) continue;
    const openEnd = text.indexOf(">", open);
    const close = text.lastIndexOf(FENCE_CLOSE);
    if (openEnd === -1 || close <= openEnd) continue;
    let code = text.slice(openEnd + 1, close);
    if (code.startsWith("\n")) code = code.slice(1);
    if (code.endsWith("\n")) code = code.slice(0, -1);
    const language = /\blanguage="([^"]*)"/.exec(text.slice(open, openEnd))?.[1];
    return { code, language };
  }
  return { code: userTexts.at(-1) ?? "" };
}

type Rule = {
  category: FindingCategory;
  severity: Severity;
  /** Languages the rule applies to; omitted = every language (also used when the language is unknown). */
  languages?: readonly LanguageId[];
  test: (line: string) => boolean;
  /** The problem in a few words, already in the form `normaliseTitle` gives. */
  title: string;
  issue: string;
  suggestion: string;
  /** Returns the corrected line, used for `fixedCode` and `improvedCode`. */
  fix?: (line: string) => string;
};

const JS_TS: readonly LanguageId[] = ["javascript", "typescript"];
const BRACE_CATCH: readonly LanguageId[] = [
  "javascript",
  "typescript",
  "java",
  "cpp",
  "csharp",
  "php",
  "swift",
  "kotlin",
];

const SQL_KEYWORD = /\b(SELECT|INSERT|UPDATE|DELETE)\b/i;
const SQL_DYNAMIC = /["'`]\s*\+|\+\s*["'`]|\$\{|\bf["']|\.format\(/;
/** `==` / `!=` that are not part of `===`, `!==`, `<=`, `>=`. */
const LOOSE_EQUALITY = /(?<![=!<>])==(?!=)|!=(?!=)/;

/** Checked in this order; findings are sorted by line, then rule order. */
const RULES: readonly Rule[] = [
  {
    category: "security",
    severity: "critical",
    languages: ["javascript", "typescript", "python", "php", "ruby"],
    test: (line) => /\beval\s*\(/.test(line),
    title: "eval() runs a string as code",
    issue: "eval() executes arbitrary code; if any part of its input is user-controlled this is a code injection risk.",
    suggestion: "Parse the data explicitly with a JSON or expression parser, or dispatch through a lookup table instead of evaluating strings.",
  },
  {
    category: "security",
    severity: "critical",
    test: (line) => SQL_KEYWORD.test(line) && SQL_DYNAMIC.test(line),
    title: "SQL is built from strings, which allows injection",
    issue: "SQL query appears to be built with string concatenation or interpolation, which allows SQL injection.",
    suggestion: "Use parameterized queries or prepared statements and pass user values as bound parameters.",
  },
  {
    category: "security",
    severity: "critical",
    test: (line) =>
      /\b\w*(password|passwd|secret|api[_-]?key|access[_-]?token|private[_-]?key)\w*["']?\s*[:=]\s*["'][^"']{4,}["']/i.test(
        line,
      ),
    title: "A credential is written in the source code",
    issue: "A credential appears to be hardcoded in the source code.",
    suggestion: "Load secrets from environment variables or a secret manager, and rotate any value that was committed.",
  },
  {
    category: "security",
    severity: "warning",
    languages: JS_TS,
    test: (line) => /\.(innerHTML|outerHTML)\s*=[^=]|dangerouslySetInnerHTML|document\.write\s*\(/.test(line),
    title: "HTML is written from a string and can run scripts",
    issue: "Writing HTML from strings can enable cross-site scripting (XSS) when the content includes user input.",
    suggestion: "Use textContent or DOM APIs, or sanitize the HTML with a vetted library before inserting it.",
  },
  {
    category: "security",
    severity: "warning",
    test: (line) => /\b(md5|sha1)\b/i.test(line),
    title: "Hash uses MD5 or SHA-1, which are broken",
    issue: "MD5 and SHA-1 are broken for security purposes.",
    suggestion: "Use SHA-256 for integrity checks and bcrypt, scrypt or Argon2 for passwords.",
  },
  {
    category: "bug",
    severity: "warning",
    languages: BRACE_CATCH,
    test: (line) => /\bcatch\s*(\([^)]*\))?\s*\{\s*\}/.test(line),
    title: "Empty catch block hides every error",
    issue: "Empty catch block silently swallows errors.",
    suggestion: "Handle the error, log it with context, or rethrow it.",
  },
  {
    category: "bug",
    severity: "warning",
    languages: ["python"],
    test: (line) => /^\s*except\s*:/.test(line),
    title: "Bare except also catches KeyboardInterrupt and SystemExit",
    issue: "Bare except: catches every exception, including KeyboardInterrupt and SystemExit.",
    suggestion: "Catch the specific exceptions you expect, or at least `except Exception:`.",
    fix: (line) => line.replace(/except\s*:/, "except Exception:"),
  },
  {
    category: "bug",
    severity: "warning",
    languages: JS_TS,
    test: (line) => /\.forEach\(\s*async\b/.test(line),
    title: "forEach does not wait for its async callback",
    issue: "forEach does not await async callbacks, so errors are unhandled and work finishes in no defined order.",
    suggestion: "Use a for...of loop with await, or Promise.all over a map.",
  },
  {
    category: "performance",
    severity: "info",
    test: (line) => /\bSELECT\s+\*/i.test(line),
    title: "SELECT * reads every column of the table",
    issue: "SELECT * fetches every column, including ones the code does not use.",
    suggestion: "Select only the columns you need.",
  },
  {
    category: "performance",
    severity: "info",
    languages: JS_TS,
    test: (line) => /JSON\.parse\(\s*JSON\.stringify\(/.test(line),
    title: "Copying through JSON loses Dates, Maps and undefined",
    issue: "Deep-cloning through a JSON round-trip is slow and drops values such as Dates, Maps and undefined.",
    suggestion: "Use structuredClone() instead.",
  },
  {
    category: "best_practice",
    severity: "info",
    languages: JS_TS,
    test: (line) => LOOSE_EQUALITY.test(line),
    title: "Loose equality converts types before it compares",
    issue: "Loose equality (== / !=) performs type coercion and can hide bugs.",
    suggestion: "Use strict equality (=== / !==).",
    fix: (line) => line.replace(/(?<![=!<>])==(?!=)/g, "===").replace(/!=(?!=)/g, "!=="),
  },
  {
    category: "best_practice",
    severity: "info",
    languages: JS_TS,
    test: (line) => /(^|[^\w$.])var\s+[\w$[{]/.test(line),
    title: "var ignores block scope and is hoisted",
    issue: "var is function-scoped and hoisted, which can cause surprising bugs.",
    suggestion: "Use const, or let when the variable is reassigned.",
    fix: (line) => line.replace(/(^|[^\w$.])var(\s+)/, "$1let$2"),
  },
  {
    category: "best_practice",
    severity: "info",
    languages: JS_TS,
    test: (line) => /\bconsole\.(log|debug)\s*\(/.test(line),
    title: "Console output was not removed",
    issue: "Debug logging left in the code.",
    suggestion: "Remove it, or use a logger with levels.",
  },
  {
    category: "best_practice",
    severity: "info",
    languages: ["python"],
    test: (line) => /\bfor\s+\w+\s+in\s+range\(\s*len\(/.test(line),
    title: "Loop goes through indexes instead of items",
    issue: "Iterating over range(len(...)) is harder to read than iterating directly.",
    suggestion: "Iterate over the sequence directly, or use enumerate() when you need the index.",
  },
  {
    category: "refactoring",
    severity: "info",
    test: (line) => /\b(TODO|FIXME|HACK|XXX)\b/.test(line),
    title: "Comment marks unfinished work",
    issue: "Unresolved TODO/FIXME marker.",
    suggestion: "Resolve it, or track it in an issue and reference the issue here.",
  },
  {
    category: "refactoring",
    severity: "info",
    test: (line) => line.length > 120,
    title: "Line is over 120 characters long",
    issue: "Line is longer than 120 characters, which hurts readability.",
    suggestion: "Split the expression or extract well-named variables.",
  },
];

/** Max findings per rule and in total, so pathological input stays small. */
const MAX_FINDINGS_PER_RULE = 3;
const MAX_FINDINGS = 15;

function rulesFor(language: string | undefined): Rule[] {
  return RULES.filter(
    (rule) => !rule.languages || (language !== undefined && rule.languages.includes(language as LanguageId)),
  );
}

/**
 * The categories of the heuristic rules for `language` that match `line`, in rule order (one entry per matching rule).
 * Injected into the Mock verifier, so it re-checks findings with exactly the rules the Mock reviews with.
 */
export function mockRuleCategories(line: string, language: string | undefined): FindingCategory[] {
  return rulesFor(language)
    .filter((rule) => rule.test(line))
    .map((rule) => rule.category);
}

/**
 * Deterministic, heuristic-only review used by the Mock provider's default mode. It is not an AI review and
 * says so in its summary. Exported so tests can compare against it.
 */
export function buildMockReview(code: string, language?: string): ReviewResult {
  const rules = rulesFor(language);
  const lines = code.split("\n");
  const perRule = new Map<Rule, number>();
  const findings: ReviewResult["findings"] = [];

  lines.forEach((line, index) => {
    for (const rule of rules) {
      if (findings.length >= MAX_FINDINGS) return;
      if (!rule.test(line)) continue;
      const count = perRule.get(rule) ?? 0;
      if (count >= MAX_FINDINGS_PER_RULE) continue;
      perRule.set(rule, count + 1);
      findings.push({
        category: rule.category,
        severity: rule.severity,
        file: null,
        line: index + 1,
        endLine: null,
        title: rule.title,
        issue: rule.issue,
        suggestion: rule.suggestion,
        fixedCode: rule.fix ? rule.fix(line).trim() : null,
      });
    }
  });

  const fixers = rules.filter((rule) => rule.fix);
  const improved = lines
    .map((line) => fixers.reduce((current, rule) => (rule.test(current) ? rule.fix!(current) : current), line))
    .join("\n");

  return {
    summary: summarize(findings),
    overallScore: scoreFromFindings(findings),
    findings,
    improvedCode: improved !== code ? improved : null,
  };
}

function summarize(findings: ReviewResult["findings"]): string {
  const prefix = MOCK_SUMMARY_PREFIX;
  if (findings.length === 0) return `${prefix} no common problem patterns were detected.`;
  const count = (severity: Severity) => findings.filter((finding) => finding.severity === severity).length;
  const noun = findings.length === 1 ? "issue" : "issues";
  return `${prefix} ${findings.length} potential ${noun} found (${count("critical")} critical, ${count("warning")} warning, ${count("info")} info).`;
}
