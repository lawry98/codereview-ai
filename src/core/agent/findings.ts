/**
 * The finding collector: the one place agent findings are validated, de-duplicated, capped and given run-unique ids
 * (`f1`, `f2`, ...). The `report_finding` tool feeds it. P4 specialists running in parallel share one collector
 * through `scoped(reporter)` views: ids, the cap and the list stay shared, while exact duplicates are rejected only
 * within one reporter, so a finding two specialists both report reaches the merge step (`merge.ts`) instead of being
 * swallowed at report time.
 *
 * Findings come from the model, which only saw untrusted code: every rule here is enforced, never assumed.
 */
import { formatIssues, SourceError } from "../errors";
import { FindingSchema, type Finding, type FindingWithId, type Severity } from "../review/schema";
import { normaliseSourcePath } from "../source/paths";

export interface FindingCollectorOptions {
  /** Most findings accepted; later ones are rejected. */
  maxFindings: number;
  /** True when `path` (already normalised) exists in the reviewed source. */
  isKnownFile(path: string): boolean | Promise<boolean>;
}

export type AddFindingResult = { ok: true; finding: FindingWithId } | { ok: false; reasons: string[] };

export interface FindingCollector {
  /**
   * Validates `finding` and records it with the next id. The stored finding has its `file` normalised. Rejected
   * findings get human-readable reasons (written for the model, which may correct and resend them).
   */
  add(finding: Finding): Promise<AddFindingResult>;
  /** Accepted findings in insertion (id) order. Returns a fresh array of copies. */
  list(): FindingWithId[];
  /** Number of accepted findings. */
  readonly size: number;
  /**
   * A view of the same collector for one `reporter` (a P4 specialist id): its `add` rejects exact duplicates only
   * among that reporter's own findings, while ids, the `maxFindings` cap, `list()`, `size`, `reporterOf` and
   * `scoped` are shared with this collector. The base collector's own `add` reports as reporter `""`.
   */
  scoped(reporter: string): FindingCollector;
  /** The reporter that recorded finding `id` (`""` for the base collector's `add`), or null for an unknown id. */
  reporterOf(id: string): string | null;
}

/** Score penalty per finding severity (the Mock heuristic rule, shared by agent runs that stop before `finish`). */
export const FINDING_SEVERITY_PENALTY: Readonly<Record<Severity, number>> = Object.freeze({
  critical: 3,
  warning: 2,
  info: 1,
});

/**
 * Overall score (1..10) derived from findings: 10 minus 3 per critical, 2 per warning and 1 per info finding, at
 * least 1; 9 when there are none (nobody gets a perfect score by default).
 */
export function scoreFromFindings(findings: readonly Pick<Finding, "severity">[]): number {
  if (findings.length === 0) return 9;
  const penalty = findings.reduce((sum, finding) => sum + FINDING_SEVERITY_PENALTY[finding.severity], 0);
  return Math.max(1, 10 - penalty);
}

/**
 * Duplicate key: normalised file, line and the issue text trimmed and lower-cased. The title is not part of it: the same
 * problem under another title is still the same problem.
 */
function duplicateKey(file: string, line: number | null, issue: string): string {
  return `${file}\u0000${line ?? ""}\u0000${issue.trim().toLowerCase()}`;
}

/**
 * Creates a collector. `add` rejects: input that fails `FindingSchema`; `file: null`; an invalid or unknown file;
 * `line: null` (agent findings point at a 1-based line of an existing file); `endLine` before `line`; a duplicate
 * (same reporter + normalised file + line + case-insensitive trimmed issue); and anything once `maxFindings` are
 * recorded (by any reporter).
 *
 * The duplicate and cap checks and the insert run synchronously after the (possibly async) `isKnownFile` lookup, so
 * concurrent `add` calls from parallel agents (on the base or any scoped view) cannot slip past them.
 */
export function createFindingCollector(options: FindingCollectorOptions): FindingCollector {
  const maxFindings = Math.max(0, Math.floor(options.maxFindings));
  const findings: FindingWithId[] = [];
  /** Duplicate keys per reporter (a map, so no reporter string can collide with another's keys). */
  const keysByReporter = new Map<string, Set<string>>();
  const reporters = new Map<string, string>();
  let nextId = 1;

  const capReached = (): AddFindingResult => ({
    ok: false,
    reasons: [`The finding limit (${maxFindings}) has been reached; no more findings can be recorded. Call finish.`],
  });

  async function add(reporter: string, input: Finding): Promise<AddFindingResult> {
    if (findings.length >= maxFindings) return capReached();
    const parsed = FindingSchema.safeParse(input);
    if (!parsed.success) return { ok: false, reasons: formatIssues(parsed.error.issues) };
    const finding = parsed.data;

    const reasons: string[] = [];
    let file: string | null = null;
    if (finding.file === null) {
      reasons.push("file: an agent finding must name the file it is in (file was null).");
    } else {
      try {
        file = normaliseSourcePath(finding.file);
      } catch (error) {
        if (!(error instanceof SourceError)) throw error;
        reasons.push(`file: ${error.message}`);
      }
    }

    if (finding.line === null) {
      reasons.push("line: an agent finding must give the 1-based line number of the problem in its file.");
    } else if (finding.endLine !== null && finding.endLine < finding.line) {
      reasons.push(`endLine: ${finding.endLine} is before line ${finding.line}; use null for a single line.`);
    }

    if (file !== null && !(await options.isKnownFile(file))) {
      reasons.push(
        "file: no file with that path exists in the reviewed code. Use the exact path shown by list_files or get_pr_diff.",
      );
    }

    // Checked after the await, synchronously with the insert: another add (from any view) may have filled the cap,
    // or one from the same reporter recorded the same finding, meanwhile.
    if (findings.length >= maxFindings) return capReached();
    const key = file === null ? null : duplicateKey(file, finding.line, finding.issue);
    const keys = keysByReporter.get(reporter);
    if (key !== null && keys?.has(key)) {
      reasons.push("This finding duplicates one already recorded (same file, line and issue).");
    }
    if (reasons.length > 0 || file === null || key === null) return { ok: false, reasons };

    const recorded: FindingWithId = { ...finding, file, id: `f${nextId++}` };
    findings.push(recorded);
    reporters.set(recorded.id, reporter);
    if (keys) keys.add(key);
    else keysByReporter.set(reporter, new Set([key]));
    return { ok: true, finding: { ...recorded } };
  }

  function view(reporter: string): FindingCollector {
    return {
      add: (input) => add(reporter, input),
      list: () => findings.map((finding) => ({ ...finding })),
      get size() {
        return findings.length;
      },
      scoped: view,
      reporterOf: (id) => reporters.get(id) ?? null,
    };
  }

  return view("");
}
