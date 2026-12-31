/**
 * The review agent's six tools: strict-compatible Zod input schemas (`buildAgentTools`) and one executor
 * (`executeAgentTool`) that runs a model's tool call against a `CodeSource` and the run's `FindingCollector`.
 *
 * Output formats are the contract in ARCHITECTURE.md ("Agent" tools table); the Mock agent policy (mock-agent.ts)
 * parses them, so change both together.
 *
 * Security: tool input comes from the model and tool output carries untrusted repository content.
 * - Inputs are parsed with the tool's schema; paths go through `normaliseSourcePath` and only listed files are read.
 * - File names, contents, patches and search matches reach the model only inside `<untrusted_content>` fences built
 *   by `fenceUntrusted` (embedded fence tags neutralised, attribute values escaped). Text outside the fences is
 *   written here and never contains repository content.
 * - Every `content` is capped at `maxToolResultChars` (fences are always closed; a trusted note says what was cut)
 *   and every `summary` at `MAX_TOOL_RESULT_SUMMARY_CHARS`.
 * - `SourceError`s (and a bad search query) become ok:false results with their safe message, so the run continues;
 *   any other error, including an abort, is rethrown.
 */
import { z } from "zod";

import { formatIssues, InputError, SourceError } from "../errors";
import { MAX_TOOL_RESULT_SUMMARY_CHARS } from "../events";
import type { ToolCall, ToolDef } from "../llm/types";
import { ModelFindingSchema, toFinding, type FindingWithId } from "../review/schema";
import { isPathWithin, isProbablyBinary, normaliseSourcePath } from "../source/paths";
import { MAX_SEARCH_QUERY_CHARS, MIN_SEARCH_QUERY_CHARS, searchSource } from "../source/search";
import type { ChangedFile, CodeSource } from "../source/types";
import { fenceUntrusted, UNTRUSTED_CONTENT_TAG, type FenceAttrs } from "../untrusted";
import type { FindingCollector } from "./findings";
import { availableAgentTools } from "./prompt";
import { isAgentToolName, type AgentLimits, type AgentToolName } from "./types";

/** Most entries one `list_files` call returns; the rest are counted ("... N more"). */
export const MAX_LIST_FILES_ENTRIES = 500;
/** Width of the right-aligned line-number gutter in `read_file` output (followed by a TAB). */
export const READ_FILE_GUTTER_WIDTH = 6;
/** Longest `finish` summary accepted. */
export const MAX_FINISH_SUMMARY_CHARS = 2_000;
/** Strings in a summarised tool input are cut to this many characters. */
export const MAX_TOOL_INPUT_STRING_CHARS = 200;
/** Longest JSON serialisation of a summarised tool input. */
export const MAX_TOOL_INPUT_JSON_CHARS = 1_000;

// ---------------------------------------------------------------------------------------------------------------
// Input schemas. Strict-compatible (ARCHITECTURE.md): every key required, `.nullable()` for optional values, no
// transforms or object-level refinements, so the Anthropic and OpenAI adapters can send them as strict tools.
// ---------------------------------------------------------------------------------------------------------------

export const GetPrDiffInputSchema = z.object({});

export const ListFilesInputSchema = z.object({
  path: z
    .string()
    .nullable()
    .describe('Directory (or file) to list, relative to the repository root, e.g. "src/lib"; null lists every file.'),
});

export const ReadFileInputSchema = z.object({
  path: z
    .string()
    .describe("Path of the file relative to the repository root, exactly as list_files or get_pr_diff shows it."),
  startLine: z.number().int().min(1).nullable().describe("First line to read (1-based), or null to start at line 1."),
  endLine: z
    .number()
    .int()
    .min(1)
    .nullable()
    .describe("Last line to read (1-based, inclusive), or null to read to the end of the file."),
});

export const SearchCodeInputSchema = z.object({
  query: z
    .string()
    .trim()
    .min(MIN_SEARCH_QUERY_CHARS)
    .max(MAX_SEARCH_QUERY_CHARS)
    .describe(
      `Literal text to find (${MIN_SEARCH_QUERY_CHARS}-${MAX_SEARCH_QUERY_CHARS} characters, case-insensitive, not a regular expression).`,
    ),
  path: z
    .string()
    .nullable()
    .describe("Directory or file to search under, relative to the repository root; null searches everything."),
});

/** `report_finding` takes exactly a finding as models write it. */
export const ReportFindingInputSchema = ModelFindingSchema;

export const FinishInputSchema = z.object({
  summary: z
    .string()
    .trim()
    .min(1)
    .max(MAX_FINISH_SUMMARY_CHARS)
    .describe("1-3 sentences on the overall code quality and the main problems found."),
  overallScore: z
    .number()
    .int()
    .min(1)
    .max(10)
    .describe("Overall score from 1 (critical issues) to 10 (excellent code)."),
});

/** The input schema of every agent tool. */
export const AGENT_TOOL_INPUT_SCHEMAS = {
  get_pr_diff: GetPrDiffInputSchema,
  list_files: ListFilesInputSchema,
  read_file: ReadFileInputSchema,
  search_code: SearchCodeInputSchema,
  report_finding: ReportFindingInputSchema,
  finish: FinishInputSchema,
} as const satisfies Record<AgentToolName, z.ZodObject>;

const TOOL_DESCRIPTIONS: Record<AgentToolName, string> = {
  get_pr_diff:
    "Returns the pull request's changed files with their status and unified diff patch. Patches can be cut for very large files; read the file for its full content.",
  list_files:
    "Lists the files at the reviewed revision (path and size in bytes, one per line), optionally only those under a directory. Returns at most 500 entries.",
  read_file:
    "Returns a file's content with each line prefixed by its 1-based line number and a tab. Pass startLine and endLine to read part of a large file, or null for the whole file.",
  search_code:
    "Literal, case-insensitive text search across the code (changed files first), optionally under a path. Returns up to 50 matches as path:line: text.",
  report_finding:
    "Records one confirmed problem. title states it in a few plain words and issue explains it; file must be an existing file's exact path and line a 1-based line number in it; endLine is the last line of a multi-line problem or null; fixedCode is a short fix snippet or null.",
  finish:
    "Ends the review with a short summary and an overall score from 1 to 10. Call it exactly once, after reporting every finding.",
};

/** The tool definitions offered to the model: all six, minus `get_pr_diff` when the target has no diff. */
export function buildAgentTools({ hasDiff }: { hasDiff: boolean }): ToolDef[] {
  return availableAgentTools(hasDiff).map((name) => ({
    name,
    description: TOOL_DESCRIPTIONS[name],
    inputSchema: AGENT_TOOL_INPUT_SCHEMAS[name],
  }));
}

// ---------------------------------------------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------------------------------------------

export interface AgentToolContext {
  source: CodeSource;
  collector: FindingCollector;
  /** The run's limits (a full `AgentLimits` fits). */
  limits: Pick<AgentLimits, "maxToolResultChars" | "maxFileBytes" | "maxSearchFiles">;
  /** True when the target has a diff; `get_pr_diff` is refused otherwise. */
  hasDiff: boolean;
  signal?: AbortSignal;
}

export interface AgentToolFinish {
  summary: string;
  overallScore: number;
}

export interface AgentToolResult {
  /** False for refused or failed calls; the runner sends them back as `isError` tool results. */
  ok: boolean;
  /** What the model sees, at most `maxToolResultChars` characters. */
  content: string;
  /** One human-readable line for the `tool_result` event, at most `MAX_TOOL_RESULT_SUMMARY_CHARS` characters. */
  summary: string;
  /** The finding recorded by a successful `report_finding`. */
  finding?: FindingWithId;
  /** Set by a successful `finish`; the runner stops after this turn. */
  finish?: AgentToolFinish;
}

/**
 * Runs one tool call. Never throws for model mistakes or source failures (they become ok:false results); rethrows
 * aborts and unexpected errors.
 */
export async function executeAgentTool(
  call: Pick<ToolCall, "name" | "input">,
  ctx: AgentToolContext,
): Promise<AgentToolResult> {
  ctx.signal?.throwIfAborted();
  const max = Math.max(0, Math.floor(ctx.limits.maxToolResultChars));
  const available = availableAgentTools(ctx.hasDiff);
  const name = String(call.name);

  if (!isAgentToolName(name) || !available.includes(name)) {
    const offered = `Available tools: ${available.join(", ")}.`;
    if (name === "get_pr_diff") {
      return finalise(
        failure(
          `Error: get_pr_diff is not available because this target has no diff. ${offered}`,
          "get_pr_diff is not available for this target",
        ),
        max,
      );
    }
    const shown = clip(oneLine(name), 64);
    return finalise(failure(`Error: unknown tool "${shown}". ${offered}`, `Unknown tool "${shown}"`), max);
  }

  // A missing input is treated as `{}` (only get_pr_diff accepts it; other tools then report the missing keys).
  const input = call.input === undefined || call.input === null ? {} : call.input;
  try {
    return finalise(await HANDLERS[name](input, ctx, max), max);
  } catch (error) {
    ctx.signal?.throwIfAborted();
    if (error instanceof SourceError || error instanceof InputError) {
      return finalise(failure(`Error: ${error.message}${errorHint(error)}`, failureSummary(name, input, error)), max);
    }
    throw error;
  }
}

type Handler = (input: unknown, ctx: AgentToolContext, max: number) => Promise<AgentToolResult>;

/** Parses the input with the tool's schema, then runs the tool; invalid input becomes an ok:false result. */
function withSchema<S extends z.ZodType>(
  name: AgentToolName,
  schema: S,
  run: (input: z.output<S>, ctx: AgentToolContext, max: number) => Promise<AgentToolResult>,
): Handler {
  return async (input, ctx, max) => {
    const parsed = schema.safeParse(input);
    if (parsed.success) return run(parsed.data, ctx, max);
    const issues = formatIssues(parsed.error.issues);
    const more = issues.length > 1 ? ` (+${issues.length - 1} more)` : "";
    return failure(
      `Error: invalid input for ${name}:\n${issues.map((issue) => `- ${issue}`).join("\n")}\nCall ${name} again with input that matches its schema.`,
      `Invalid input for ${name}: ${issues[0] ?? "invalid value"}${more}`,
    );
  };
}

const HANDLERS: Record<AgentToolName, Handler> = {
  get_pr_diff: withSchema("get_pr_diff", GetPrDiffInputSchema, runGetPrDiff),
  list_files: withSchema("list_files", ListFilesInputSchema, runListFiles),
  read_file: withSchema("read_file", ReadFileInputSchema, runReadFile),
  search_code: withSchema("search_code", SearchCodeInputSchema, runSearchCode),
  report_finding: withSchema("report_finding", ReportFindingInputSchema, runReportFinding),
  finish: withSchema("finish", FinishInputSchema, runFinish),
};

const NO_PATCH_NOTE = "(no patch: the file is binary or its diff is too large; read the file instead)";

async function runGetPrDiff(_input: unknown, ctx: AgentToolContext, max: number): Promise<AgentToolResult> {
  const files = await ctx.source.changedFiles({ signal: ctx.signal });
  if (files === null) {
    return failure(
      "Error: this target has no diff (it is a whole repository). Use list_files and read_file instead.",
      "No diff for this target",
    );
  }
  const additions = files.reduce((sum, file) => sum + file.additions, 0);
  const deletions = files.reduce((sum, file) => sum + file.deletions, 0);
  const headline = `${plural(files.length, "changed file")} (+${additions} -${deletions})`;
  const bodies = files.map((file) => splitPatch(file.patch ?? NO_PATCH_NOTE));
  const units = bodies.flat();

  /** How many files `shown` patch lines cover, and whether the last of them is cut. */
  const layout = (shown: number) => {
    let remaining = shown;
    let count = 0;
    let partial = false;
    for (let index = 0; index < files.length && remaining > 0; index++) {
      const take = Math.min(remaining, bodies[index].length);
      remaining -= take;
      count++;
      partial = take < bodies[index].length;
    }
    return { count, partial };
  };
  const build = (shown: number): string => {
    const parts = [headline];
    let remaining = shown;
    for (let index = 0; index < files.length && remaining > 0; index++) {
      const take = Math.min(remaining, bodies[index].length);
      remaining -= take;
      parts.push(fence(diffAttrs(files[index]), bodies[index].slice(0, take)));
    }
    if (shown < units.length) {
      const { count, partial } = layout(shown);
      parts.push(
        `(Output limit of ${max} characters reached: ${count} of ${files.length} files shown${
          partial ? ", the last one only in part" : ""
        }. Narrow the request: read the remaining changed files with read_file.)`,
      );
    }
    return parts.join("\n");
  };

  const fitted = fitOutput(max, units, build);
  if (!fitted) return limitTooSmall(max, `${headline} (output limit too small)`);
  const truncated = fitted.shown < units.length;
  return {
    ok: true,
    content: fitted.content,
    summary: truncated ? `${headline}, ${layout(fitted.shown).count} shown (output limit)` : headline,
  };
}

function diffAttrs(file: ChangedFile): FenceAttrs {
  return {
    source: "diff",
    path: file.path,
    status: file.status,
    previous_path: file.status === "renamed" ? file.previousPath : null,
  };
}

async function runListFiles(
  input: z.output<typeof ListFilesInputSchema>,
  ctx: AgentToolContext,
  max: number,
): Promise<AgentToolResult> {
  const prefix = input.path === null ? null : normaliseSourcePath(input.path);
  const listed = await ctx.source.listFiles({ signal: ctx.signal });
  const matched = prefix === null ? listed : listed.filter((file) => isPathWithin(file.path, prefix));
  const where = prefix === null ? "" : ` under ${prefix}`;

  if (matched.length === 0) {
    return {
      ok: true,
      content:
        prefix === null
          ? "No files found."
          : "No files found under that path. Call list_files with path null to see every file.",
      summary: `No files${where}`,
    };
  }

  const units = matched.slice(0, MAX_LIST_FILES_ENTRIES).map((file) => `${file.path}\t${file.size}`);
  const build = (shown: number): string => {
    const parts = [
      `${plural(matched.length, "file")}${prefix === null ? "" : " under the requested path"}, one per line: path, a tab, then the size in bytes.`,
      fence({ source: "file_list", path: prefix }, units.slice(0, shown)),
    ];
    const more = matched.length - shown;
    if (more > 0) {
      parts.push(
        `... ${plural(more, "more file")} not shown${
          shown < units.length ? ` (output limit of ${max} characters reached)` : ""
        }. Narrow the request with a path prefix.`,
      );
    }
    return parts.join("\n");
  };

  const fitted = fitOutput(max, units, build);
  if (!fitted) return limitTooSmall(max, `Listed ${plural(matched.length, "file")}${where} (output limit too small)`);
  const summary =
    fitted.shown === matched.length
      ? `Listed ${plural(matched.length, "file")}${where}`
      : `Listed ${fitted.shown} of ${matched.length} files${where}`;
  return { ok: true, content: fitted.content, summary };
}

/** Splits file content into lines on "\n", dropping a trailing "\r" per line (as `searchSource` numbers them). */
function splitLines(content: string): string[] {
  if (content === "") return [];
  const lines = content.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  if (content.endsWith("\n")) lines.pop();
  return lines;
}

function splitPatch(patch: string): string[] {
  return patch.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
}

function gutter(lineNumber: number): string {
  return `${String(lineNumber).padStart(READ_FILE_GUTTER_WIDTH)}\t`;
}

async function runReadFile(
  input: z.output<typeof ReadFileInputSchema>,
  ctx: AgentToolContext,
  max: number,
): Promise<AgentToolResult> {
  const { source, limits, signal } = ctx;
  const path = normaliseSourcePath(input.path);

  // The listing gives the size before any read, so the tool's own byte limit holds whatever the source allows.
  const entry = (await source.listFiles({ signal })).find((file) => file.path === path);
  if (!entry) throw new SourceError("not_found", "The file was not found in this source.");
  if (entry.size > limits.maxFileBytes) throw tooLarge(entry.size, limits.maxFileBytes);
  const file = await source.readFile(path, { signal });
  if (file.size > limits.maxFileBytes) throw tooLarge(file.size, limits.maxFileBytes);
  if (isProbablyBinary(file.content)) throw new SourceError("binary");

  const lines = splitLines(file.content);
  const total = lines.length;
  if (input.startLine !== null && input.endLine !== null && input.endLine < input.startLine) {
    return failure(
      `Error: endLine (${input.endLine}) is before startLine (${input.startLine}).`,
      `Could not read ${path}: endLine is before startLine`,
    );
  }
  const start = input.startLine ?? 1;
  if (start > total && !(total === 0 && start === 1)) {
    return failure(
      `Error: startLine ${start} is beyond the end of the file (${plural(total, "line")}).`,
      `Could not read ${path}: startLine ${start} is beyond the end (${plural(total, "line")})`,
    );
  }
  const end = Math.min(input.endLine ?? total, total);

  if (total === 0) {
    const content = `${fence({ source: "file", path, total_lines: 0 }, [])}\n(The file is empty.)`;
    if (content.length > max) return limitTooSmall(max, `Read ${path} (empty file)`);
    return { ok: true, content, summary: `Read ${path} (empty file)` };
  }

  const units = lines.slice(start - 1, end).map((text, index) => `${gutter(start + index)}${text}`);
  const attrs = (shown: number): FenceAttrs => ({
    source: "file",
    path,
    lines: `${start}-${start + shown - 1}`,
    total_lines: total,
  });
  const build = (shown: number): string => {
    const parts = [fence(attrs(shown), units.slice(0, shown))];
    if (shown < units.length) {
      parts.push(
        `(Output limit of ${max} characters reached: showing lines ${start}-${start + shown - 1} of the requested ${start}-${end}. Call read_file again with startLine ${start + shown} to read more.)`,
      );
    }
    return parts.join("\n");
  };

  const fitted = fitOutput(max, units, build);
  if (fitted && fitted.shown > 0) {
    const shownEnd = start + fitted.shown - 1;
    const cut = fitted.shown < units.length ? " (output limit)" : "";
    return { ok: true, content: fitted.content, summary: `Read ${path} lines ${start}-${shownEnd} of ${total}${cut}` };
  }

  // Not even the first requested line fits (e.g. minified code): show as much of it as fits.
  const firstLine = lines[start - 1];
  const buildCut = (chars: number): string => {
    const text = cutAt(firstLine, chars);
    return `${fence(attrs(1), [`${gutter(start)}${text}`])}\n(Output limit of ${max} characters reached: line ${start} is too long and was cut after ${text.length} characters. Use search_code to find specific text in this file.)`;
  };
  const cutFit = fitOutput(max, Array.from({ length: firstLine.length }, () => 1), buildCut);
  if (!cutFit) return limitTooSmall(max, `Read ${path} (output limit too small)`);
  return { ok: true, content: cutFit.content, summary: `Read ${path} line ${start} of ${total} (cut, output limit)` };
}

function tooLarge(size: number, limit: number): SourceError {
  return new SourceError("too_large", `The file is too large to read (${size} bytes; the limit is ${limit}).`);
}

async function runSearchCode(
  input: z.output<typeof SearchCodeInputSchema>,
  ctx: AgentToolContext,
  max: number,
): Promise<AgentToolResult> {
  const prefix = input.path === null ? null : normaliseSourcePath(input.path);
  const result = await searchSource(
    ctx.source,
    { query: input.query, path: prefix },
    { maxSearchFiles: ctx.limits.maxSearchFiles, maxFileBytes: ctx.limits.maxFileBytes, signal: ctx.signal },
  );
  const { matches } = result;
  const searched = `searched ${plural(result.filesScanned, "file")}${
    result.filesSkipped > 0 ? `, skipped ${result.filesSkipped}` : ""
  }`;
  const overBudget =
    result.filesOverBudget > 0
      ? `The run's file-read budget is used up, so ${plural(result.filesOverBudget, "file")} could not be read and ${
          result.filesOverBudget === 1 ? "was" : "were"
        } not searched; only files already read can still be searched. Work with the files already read.`
      : null;
  const stoppedEarly = result.truncated
    ? "The search stopped early (match or file limit), so more matches may exist; narrow it with a more specific query or a path prefix."
    : null;
  const caveats = [overBudget, stoppedEarly].filter((text): text is string => text !== null);

  if (matches.length === 0) {
    return {
      ok: true,
      content: clip([`No matches (${searched}).`, ...caveats].join(" "), max),
      summary: overBudget
        ? "No matches (file-read budget used up)"
        : result.truncated
          ? "No matches (search stopped early)"
          : "No matches",
    };
  }

  const headline = `${plural(matches.length, "match", "matches")} in ${plural(
    new Set(matches.map((match) => match.path)).size,
    "file",
  )}`;
  const units = matches.map((match) => `${match.path}:${match.line}: ${match.text}`);
  const build = (shown: number): string => {
    const parts = [
      `${headline} (${searched}). One per line: path:line: text.`,
      fence({ source: "search", query: input.query, path: prefix }, units.slice(0, shown)),
    ];
    if (shown < units.length) {
      parts.push(
        `(Output limit of ${max} characters reached: showing ${shown} of ${matches.length} matches. Narrow the search with a more specific query or a path prefix.)`,
      );
      if (overBudget) parts.push(`(${overBudget})`);
    } else {
      for (const caveat of caveats) parts.push(`(${caveat})`);
    }
    return parts.join("\n");
  };

  const fitted = fitOutput(max, units, build);
  if (!fitted) return limitTooSmall(max, `${headline} (output limit too small)`);
  const notes: string[] = [];
  if (fitted.shown < matches.length) notes.push(`${fitted.shown} shown, output limit`);
  if (result.truncated) notes.push("more not shown");
  if (overBudget) notes.push("file-read budget used up");
  return { ok: true, content: fitted.content, summary: notes.length ? `${headline} (${notes.join("; ")})` : headline };
}

async function runReportFinding(
  input: z.output<typeof ReportFindingInputSchema>,
  ctx: AgentToolContext,
): Promise<AgentToolResult> {
  const added = await ctx.collector.add(toFinding(input));
  if (!added.ok) {
    return failure(
      `The finding was not recorded:\n${added.reasons.map((reason) => `- ${reason}`).join("\n")}\nFix the problem and call report_finding again, or move on.`,
      `Finding rejected: ${added.reasons[0] ?? "invalid finding"}`,
    );
  }
  const { finding } = added;
  const lines =
    finding.line === null
      ? ""
      : finding.endLine !== null && finding.endLine !== finding.line
        ? `:${finding.line}-${finding.endLine}`
        : `:${finding.line}`;
  return {
    ok: true,
    content: `Recorded finding ${finding.id}.`,
    summary: `Recorded ${finding.id}: ${finding.severity} ${finding.category.replace(/_/g, " ")} at ${finding.file}${lines}`,
    finding,
  };
}

async function runFinish(input: z.output<typeof FinishInputSchema>): Promise<AgentToolResult> {
  return {
    ok: true,
    content: "Review finished.",
    summary: `Finished with score ${input.overallScore}/10`,
    finish: { summary: input.summary, overallScore: input.overallScore },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------------------------

function fence(attrs: FenceAttrs, lines: readonly string[]): string {
  return fenceUntrusted(UNTRUSTED_CONTENT_TAG, lines.join("\n"), attrs);
}

function failure(content: string, summary: string): AgentToolResult {
  return { ok: false, content, summary };
}

/** Caps `content` at `max` and `summary` at the event limit (one line). Fenced outputs already fit. */
function finalise(result: AgentToolResult, max: number): AgentToolResult {
  return {
    ...result,
    content: clip(result.content, max),
    summary: clip(oneLine(result.summary), MAX_TOOL_RESULT_SUMMARY_CHARS),
  };
}

function limitTooSmall(max: number, summary: string): AgentToolResult {
  return {
    ok: true,
    content: clip(`(The output limit of ${max} characters is too small to show this result.)`, max),
    summary,
  };
}

const ERROR_HINTS: Partial<Record<SourceError["kind"], string>> = {
  not_found: " Use list_files to see the available paths.",
  invalid_path: " Use a path relative to the repository root, exactly as list_files shows it.",
  too_large: " This file cannot be read; review other files.",
  binary: " Binary files cannot be reviewed.",
};

function errorHint(error: SourceError | InputError): string {
  return error instanceof SourceError ? (ERROR_HINTS[error.kind] ?? "") : "";
}

function failureSummary(name: AgentToolName, input: unknown, error: SourceError | InputError): string {
  const path =
    typeof input === "object" && input !== null && typeof (input as { path?: unknown }).path === "string"
      ? (input as { path: string }).path
      : null;
  switch (name) {
    case "read_file":
      return `Could not read ${path ?? "the file"}: ${error.message}`;
    case "list_files":
      return `Could not list files: ${error.message}`;
    case "search_code":
      return `Search failed: ${error.message}`;
    case "get_pr_diff":
      return `Could not load the diff: ${error.message}`;
    default:
      return `${name} failed: ${error.message}`;
  }
}

/**
 * Picks the largest `shown` (number of units) whose `build(shown)` is at most `max` characters, preferring all
 * units. `build(n)` must grow with `n` for n < total (each unit adds text). Returns null when not even
 * `build(0)` fits. `units` bound the search cheaply: `build(n)` contains its first n units, so once their lengths
 * alone exceed `max`, larger n cannot fit.
 */
function fitOutput(
  max: number,
  units: readonly string[] | readonly number[],
  build: (shown: number) => string,
): { content: string; shown: number } | null {
  const total = units.length;
  let bound = total;
  let length = 0;
  for (let index = 0; index < total; index++) {
    const unit = units[index];
    length += typeof unit === "number" ? unit : unit.length;
    if (length > max) {
      bound = index;
      break;
    }
  }
  if (bound === total) {
    const full = build(total);
    if (full.length <= max) return { content: full, shown: total };
  }

  const first = build(0);
  if (first.length > max) return null;
  let best = { content: first, shown: 0 };
  let low = 0;
  let high = Math.min(bound, total - 1);
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const content = build(mid);
    if (content.length <= max) {
      low = mid;
      best = { content, shown: mid };
    } else {
      high = mid - 1;
    }
  }
  return best;
}

/** `text` cut to at most `chars` characters without splitting a surrogate pair. */
function cutAt(text: string, chars: number): string {
  if (text.length <= chars) return text;
  let end = Math.max(0, chars);
  const last = text.charCodeAt(end - 1);
  if (end > 0 && last >= 0xd800 && last <= 0xdbff) end -= 1;
  return text.slice(0, end);
}

/** `text` cut to at most `max` characters, ending with "…" when cut. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= 0) return "";
  return `${cutAt(text, max - 1)}…`;
}

/** Replaces line breaks and other control characters with spaces. */
function oneLine(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, " ");
}

function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Tool input summaries for `tool_call` events
// ---------------------------------------------------------------------------------------------------------------

const MAX_INPUT_DEPTH = 6;
const MAX_INPUT_ITEMS = 50;

function pruneInput(value: unknown, maxString: number, depth: number): unknown {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (typeof value === "string") return clip(value, maxString);
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) {
    if (depth >= MAX_INPUT_DEPTH) return "[…]";
    const items = value.slice(0, MAX_INPUT_ITEMS).map((item) => pruneInput(item, maxString, depth + 1) ?? null);
    if (value.length > MAX_INPUT_ITEMS) items.push(`… ${value.length - MAX_INPUT_ITEMS} more`);
    return items;
  }
  if (typeof value === "object") {
    if (depth >= MAX_INPUT_DEPTH) return "{…}";
    const out: Record<string, unknown> = {};
    const entries = Object.entries(value as Record<string, unknown>);
    for (const [key, item] of entries.slice(0, MAX_INPUT_ITEMS)) {
      const pruned = pruneInput(item, maxString, depth + 1);
      if (pruned !== undefined) out[clip(key, maxString)] = pruned;
    }
    if (entries.length > MAX_INPUT_ITEMS) out["…"] = `${entries.length - MAX_INPUT_ITEMS} more keys`;
    return out;
  }
  return undefined; // functions, symbols, undefined
}

/** Puts a known tool's declared keys first, in schema order, so events read the same whatever order the model used. */
function orderKeys(name: string, value: unknown): unknown {
  if (!isAgentToolName(name) || typeof value !== "object" || value === null || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  const declared = Object.keys(AGENT_TOOL_INPUT_SCHEMAS[name].shape).filter((key) => Object.hasOwn(record, key));
  const ordered: Record<string, unknown> = {};
  for (const key of declared) ordered[key] = record[key];
  for (const [key, item] of Object.entries(record)) if (!Object.hasOwn(ordered, key)) ordered[key] = item;
  return ordered;
}

/**
 * A copy of a model's tool input that is safe to put in a `tool_call` event: JSON-serialisable, strings cut to
 * `MAX_TOOL_INPUT_STRING_CHARS` (shorter if needed), and at most `MAX_TOOL_INPUT_JSON_CHARS` characters as JSON. When
 * no structured copy fits, a cut string of the compact JSON is returned instead.
 */
export function summariseToolInput(name: string, input: unknown): unknown {
  const ordered = orderKeys(name, input);
  let compact = "null";
  for (const maxString of [MAX_TOOL_INPUT_STRING_CHARS, 80, 32]) {
    const pruned = pruneInput(ordered, maxString, 0) ?? null;
    compact = JSON.stringify(pruned);
    if (compact.length <= MAX_TOOL_INPUT_JSON_CHARS) return pruned;
  }
  let preview = clip(compact, MAX_TOOL_INPUT_JSON_CHARS - 2);
  for (let encoded = JSON.stringify(preview); encoded.length > MAX_TOOL_INPUT_JSON_CHARS; ) {
    preview = clip(preview, preview.length - (encoded.length - MAX_TOOL_INPUT_JSON_CHARS) - 1);
    encoded = JSON.stringify(preview);
  }
  return preview;
}
