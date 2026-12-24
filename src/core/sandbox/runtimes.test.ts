import { describe, expect, it } from "vitest";

import { MAX_SANDBOX_META_CHARS, SANDBOX_LANGUAGES, type SandboxLanguage } from "../events";
import {
  describeTestCommand,
  describeTestPathRule,
  isValidTestPath,
  MAX_SANDBOX_TEST_PATH_CHARS,
  runtimeFor,
  sandboxLanguageOf,
  testCommand,
} from "./runtimes";

describe("sandboxLanguageOf", () => {
  it.each([
    ["src/a.js", "javascript"],
    ["a.mjs", "javascript"],
    ["lib/b.cjs", "javascript"],
    ["src/a.ts", "typescript"],
    ["a.mts", "typescript"],
    ["deep/dir/b.cts", "typescript"],
    ["app/main.py", "python"],
    ["a.b.c.py", "python"],
  ] as const)("%s -> %s", (path, language) => {
    expect(sandboxLanguageOf(path)).toBe(language);
  });

  it.each([
    "src/App.jsx",
    "src/App.tsx",
    "src/a.JS",
    "src/a.Ts",
    "main.PY",
    "types.pyi",
    "script.pyw",
    "src/Main.java",
    "Makefile",
    "README.md",
    "package.json",
    ".py",
    "dir/.js",
    "src.js/file",
    "",
  ])("%s -> null", (path) => {
    expect(sandboxLanguageOf(path)).toBeNull();
  });
});

describe("runtimeFor", () => {
  it("runs JavaScript and TypeScript on node and Python on python", () => {
    expect(runtimeFor("javascript")).toBe("node");
    expect(runtimeFor("typescript")).toBe("node");
    expect(runtimeFor("python")).toBe("python");
  });
});

describe("testCommand", () => {
  it("returns the fixed argv per language", () => {
    expect(testCommand("javascript", "src/a.test.js")).toEqual(["node", "--test", "src/a.test.js"]);
    expect(testCommand("typescript", "src/a.test.ts")).toEqual([
      "node",
      "--experimental-strip-types",
      "--test",
      "src/a.test.ts",
    ]);
    expect(testCommand("python", "tests/test_a.py")).toEqual(["python", "-m", "unittest", "-v", "tests/test_a.py"]);
  });

  it("returns a fresh array each time", () => {
    const first = testCommand("javascript", "a.test.js");
    first.push("--inject");
    expect(testCommand("javascript", "a.test.js")).toEqual(["node", "--test", "a.test.js"]);
  });

  it("refuses paths that are not valid test paths", () => {
    expect(() => testCommand("javascript", "../a.test.js")).toThrow("not valid");
    expect(() => testCommand("javascript", "--eval=process.exit(0)")).toThrow("not valid");
    expect(() => testCommand("python", "src/a.test.js")).toThrow("not valid");
    expect(() => testCommand("typescript", "a.test.js")).toThrow("not valid");
  });

  it("keeps the displayed command within the sandbox_result command bound", () => {
    const longPath = (suffix: string) => `${"d".repeat(MAX_SANDBOX_TEST_PATH_CHARS - suffix.length - 1)}/${suffix}`;
    const paths: Record<SandboxLanguage, string> = {
      javascript: longPath("a.test.cjs"),
      typescript: longPath("a.test.mts"),
      python: longPath("test_a.py"),
    };
    for (const language of SANDBOX_LANGUAGES) {
      expect(paths[language]).toHaveLength(MAX_SANDBOX_TEST_PATH_CHARS);
      expect(testCommand(language, paths[language]).join(" ").length).toBeLessThanOrEqual(MAX_SANDBOX_META_CHARS);
    }
  });

  it("describes the command with a placeholder", () => {
    expect(describeTestCommand("javascript")).toBe("node --test <testPath>");
    expect(describeTestCommand("typescript")).toBe("node --experimental-strip-types --test <testPath>");
    expect(describeTestCommand("python", "X")).toBe("python -m unittest -v X");
  });
});

describe("isValidTestPath", () => {
  const valid: Array<[SandboxLanguage, string]> = [
    ["javascript", "a.test.js"],
    ["javascript", "src/lib/parse.test.mjs"],
    ["javascript", "src/my-dir/v1.2_x.test.cjs"],
    ["typescript", "src/a.test.ts"],
    ["typescript", "a.test.mts"],
    ["typescript", "test/b.test.cts"],
    ["python", "test_a.py"],
    ["python", "tests/test_parse_2.py"],
    ["python", "src/_pkg/Sub/test_.py"],
  ];
  it.each(valid)("%s accepts %s", (language, path) => {
    expect(isValidTestPath(language, path)).toBe(true);
  });

  const invalid: Array<[SandboxLanguage, string, string]> = [
    // Traversal, absolute and unnormalised paths.
    ["javascript", "../a.test.js", "parent segment"],
    ["javascript", "src/../../a.test.js", "nested parent segment"],
    ["python", "../test_a.py", "parent segment"],
    ["javascript", "/tmp/a.test.js", "absolute"],
    ["python", "/work/test_a.py", "absolute"],
    ["javascript", "C:/a.test.js", "drive letter"],
    ["javascript", "src\\a.test.js", "backslash"],
    ["javascript", "./a.test.js", "leading ./"],
    ["javascript", "src//a.test.js", "repeated slash"],
    ["javascript", "src/./a.test.js", "dot segment"],
    ["javascript", "src/a.test.js/", "trailing slash"],
    ["javascript", "a.test.js\u0000", "NUL"],
    ["javascript", "a\n.test.js", "line break"],
    ["javascript", "", "empty"],
    // Wrong extension or name for the language.
    ["javascript", "a.test.ts", "TS extension for JS"],
    ["javascript", "a.spec.js", "spec instead of test"],
    ["javascript", "a.js", "not a test file"],
    ["javascript", "a.test.jsx", "JSX"],
    ["javascript", "a.test.JS", "upper-case extension"],
    ["typescript", "a.test.js", "JS extension for TS"],
    ["typescript", "a.test.tsx", "TSX"],
    ["typescript", "a.test.d.ts.map", "not .ts"],
    ["python", "a_test.py", "suffix style"],
    ["python", "test_a.js", "JS for Python"],
    ["python", "Test_a.py", "capital T"],
    ["python", "test-a.py", "hyphen in module"],
    ["python", "test_a.b.py", "dot in module"],
    ["python", "my-tests/test_a.py", "hyphen in package"],
    ["python", "1tests/test_a.py", "package starting with a digit"],
    // Option-like, hidden and glob-like names.
    ["javascript", "-a.test.js", "leading hyphen"],
    ["javascript", "--test.test.js", "option-like"],
    ["javascript", "src/-x/a.test.js", "segment with leading hyphen"],
    ["javascript", ".hidden/a.test.js", "hidden directory"],
    ["javascript", ".test.js", "dotfile"],
    ["javascript", "*.test.js", "glob star"],
    ["javascript", "a?.test.js", "glob question mark"],
    ["javascript", "{a,b}.test.js", "glob braces"],
    ["javascript", "[a].test.js", "glob brackets"],
    ["javascript", "a b.test.js", "space"],
    ["javascript", "$(x).test.js", "shell syntax"],
    ["javascript", "\u00e9.test.js", "non-ASCII"],
    // Too long.
    ["javascript", `${"a".repeat(MAX_SANDBOX_TEST_PATH_CHARS - 7)}.test.js`, "201 characters"],
  ];
  it.each(invalid)("%s rejects %j (%s)", (language, path) => {
    expect(isValidTestPath(language, path)).toBe(false);
  });

  it("accepts a path of exactly the maximum length", () => {
    expect(isValidTestPath("javascript", `${"a".repeat(MAX_SANDBOX_TEST_PATH_CHARS - 8)}.test.js`)).toBe(true);
  });

  it("rejects non-string input", () => {
    expect(isValidTestPath("javascript", undefined as unknown as string)).toBe(false);
    expect(isValidTestPath("python", 42 as unknown as string)).toBe(false);
  });

  it("describes each language's naming rule", () => {
    expect(describeTestPathRule("javascript")).toContain("<name>.test.js");
    expect(describeTestPathRule("typescript")).toContain("<name>.test.ts");
    expect(describeTestPathRule("python")).toContain("test_<name>.py");
  });
});
