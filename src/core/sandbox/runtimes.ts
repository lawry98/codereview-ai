/**
 * Which findings a sandbox can prove and how a test runs: language by file extension, the runtime for a language,
 * the fixed test command (argv, chosen by core, never by the model) and the test-file naming rule.
 *
 * Tests use only the standard library and the built-in runners (`node --test`, `python -m unittest`): sandboxes have
 * no network, so nothing can be installed. JSX/TSX are not supported: they need a transform the sandbox lacks.
 *
 * SDK-free (no Node or browser APIs), so it runs anywhere core does.
 */
import type { SandboxLanguage } from "../events";
import { normaliseSourcePath } from "../source/paths";
import type { SandboxRuntime } from "./types";

/**
 * Longest test path accepted (`isValidTestPath`). Keeps `testCommand(...).join(" ")` within the 300-character
 * `sandbox_result.command` bound and the path within its `testPath` bound.
 */
export const MAX_SANDBOX_TEST_PATH_CHARS = 200;

// Exact, lower-case extensions: Node picks the module format and type stripping, and Python imports, by them.
const LANGUAGE_BY_EXTENSION: ReadonlyMap<string, SandboxLanguage> = new Map([
  ["js", "javascript"],
  ["mjs", "javascript"],
  ["cjs", "javascript"],
  ["ts", "typescript"],
  ["mts", "typescript"],
  ["cts", "typescript"],
  ["py", "python"],
]);

const RUNTIME_BY_LANGUAGE: Readonly<Record<SandboxLanguage, SandboxRuntime>> = {
  javascript: "node",
  typescript: "node",
  python: "python",
};

/** The command before the test path, per language. */
const COMMAND_PREFIX: Readonly<Record<SandboxLanguage, readonly string[]>> = {
  javascript: ["node", "--test"],
  typescript: ["node", "--experimental-strip-types", "--test"],
  python: ["python", "-m", "unittest", "-v"],
};

/**
 * Language a sandbox proof would use for `path`, by its exact extension: `.js .mjs .cjs` -> javascript,
 * `.ts .mts .cts` -> typescript, `.py` -> python; null for anything else (JSX/TSX, upper-case extensions, other
 * languages, files without an extension, dotfiles such as `.py`).
 */
export function sandboxLanguageOf(path: string): SandboxLanguage | null {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  return LANGUAGE_BY_EXTENSION.get(name.slice(dot + 1)) ?? null;
}

/** The sandbox runtime that runs tests of `language`. */
export function runtimeFor(language: SandboxLanguage): SandboxRuntime {
  return RUNTIME_BY_LANGUAGE[language];
}

/** A file or directory name of a JavaScript/TypeScript test path: no leading `.` or `-`, no glob characters. */
const NODE_SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const NODE_TEST_FILE: Readonly<Record<"javascript" | "typescript", RegExp>> = {
  javascript: /^[A-Za-z0-9_][A-Za-z0-9_.-]*\.test\.(?:js|mjs|cjs)$/,
  typescript: /^[A-Za-z0-9_][A-Za-z0-9_.-]*\.test\.(?:ts|mts|cts)$/,
};
/** Python directories and test modules must be importable names (`unittest` turns the path into a module name). */
const PYTHON_DIR = /^[A-Za-z_][A-Za-z0-9_]*$/;
const PYTHON_TEST_FILE = /^test_[A-Za-z0-9_]*\.py$/;

/**
 * True when `path` may be used as a new test file for `language`: already normalised (relative, no `.`/`..`
 * segments, no repeated or trailing `/`, no backslash or control characters), at most `MAX_SANDBOX_TEST_PATH_CHARS`
 * characters, and named by the language's rule: `*.test.js|mjs|cjs` (javascript), `*.test.ts|mts|cts`
 * (typescript), each name of letters, digits, `_`, `-` and `.` without a leading `.` or `-`; `test_*.py` (python)
 * in directories with identifier names. Whether the file is new is checked against the workspace by
 * `validateSandboxPlan`.
 */
export function isValidTestPath(language: SandboxLanguage, path: string): boolean {
  if (typeof path !== "string" || path.length === 0 || path.length > MAX_SANDBOX_TEST_PATH_CHARS) return false;
  let normalised: string;
  try {
    normalised = normaliseSourcePath(path);
  } catch {
    return false;
  }
  if (normalised !== path) return false;

  const segments = path.split("/");
  const fileName = segments.pop() ?? "";
  if (language === "python") {
    return segments.every((segment) => PYTHON_DIR.test(segment)) && PYTHON_TEST_FILE.test(fileName);
  }
  return segments.every((segment) => NODE_SEGMENT.test(segment)) && NODE_TEST_FILE[language].test(fileName);
}

/** The test-file naming rule of `language`, as shown to the prover and in validation reasons. */
export function describeTestPathRule(language: SandboxLanguage): string {
  switch (language) {
    case "javascript":
      return 'a new file named "<name>.test.js", "<name>.test.mjs" or "<name>.test.cjs"';
    case "typescript":
      return 'a new file named "<name>.test.ts", "<name>.test.mts" or "<name>.test.cts"';
    case "python":
      return (
        'a new file named "test_<name>.py" (letters, digits and underscores), ' +
        "in directories with Python identifier names"
      );
  }
}

/** The command shown to the prover, with `placeholder` in place of the test path. */
export function describeTestCommand(language: SandboxLanguage, placeholder = "<testPath>"): string {
  return [...COMMAND_PREFIX[language], placeholder].join(" ");
}

/**
 * The argv that runs the test file `testPath` from the workspace root: `node --test <path>` (javascript),
 * `node --experimental-strip-types --test <path>` (typescript), `python -m unittest -v <path>` (python).
 * Throws a plain `Error` when `testPath` is not `isValidTestPath` for `language` (a caller bug: plans are validated
 * first), so no unchecked text ever becomes an argument.
 */
export function testCommand(language: SandboxLanguage, testPath: string): string[] {
  if (!isValidTestPath(language, testPath)) throw new Error("testCommand: the test path is not valid.");
  return [...COMMAND_PREFIX[language], testPath];
}
