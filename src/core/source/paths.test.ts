import { describe, expect, it } from "vitest";

import { SourceError, toErrorInfo } from "../errors";
import { LANGUAGE_IDS } from "../review/schema";
import {
  BINARY_SNIFF_CHARS,
  isPathWithin,
  isProbablyBinary,
  isSearchablePath,
  languageFromPath,
  MAX_SOURCE_PATH_LENGTH,
  normaliseSourcePath,
} from "./paths";

function invalidPathError(input: string): SourceError {
  try {
    normaliseSourcePath(input);
  } catch (error) {
    expect(error).toBeInstanceOf(SourceError);
    return error as SourceError;
  }
  throw new Error(`expected ${JSON.stringify(input)} to be rejected`);
}

describe("normaliseSourcePath", () => {
  it.each([
    ["./a//b/", "a/b"],
    ["src/core/index.ts", "src/core/index.ts"],
    ["a", "a"],
    ["a/", "a"],
    ["././a", "a"],
    ["a/./b", "a/b"],
    ["a///b//c", "a/b/c"],
    [".github/workflows/ci.yml", ".github/workflows/ci.yml"],
    [".env.example", ".env.example"],
    ["a/.../b", "a/.../b"],
    ["..a/b..", "..a/b.."],
    ["%2e%2e/etc/passwd", "%2e%2e/etc/passwd"],
    ["dir with spaces/file name.ts", "dir with spaces/file name.ts"],
    ["unicode/\u00e9t\u00e9.py", "unicode/\u00e9t\u00e9.py"],
  ])("normalises %j to %j", (input, expected) => {
    expect(normaliseSourcePath(input)).toBe(expected);
  });

  it.each([
    ["empty", ""],
    ["only a dot", "."],
    ["only slashes and dots", "./"],
    ["parent at the start", "../a"],
    ["parent in the middle", "a/../b"],
    ["parent at the end", "a/.."],
    ["parent only", ".."],
    ["parent after a leading ./", "./../a"],
    ["absolute posix path", "/etc/passwd"],
    ["root", "/"],
    ["windows drive path", "C:\\x"],
    ["windows drive path with a forward slash", "C:/x"],
    ["drive-relative path", "c:x"],
    ["backslash separator", "a\\b"],
    ["UNC path", "\\\\server\\share"],
    ["NUL character", "a\u0000b"],
    ["newline", "a\nb"],
    ["tab", "a\tb"],
    ["DEL character", "a\u007fb"],
    ["C1 control character", "a\u0085b"],
    ["more than 1,000 characters", "a".repeat(MAX_SOURCE_PATH_LENGTH + 1)],
  ])("rejects %s", (_name, input) => {
    const error = invalidPathError(input);
    expect(error.kind).toBe("invalid_path");
    expect(error.code).toBe("source_invalid_path");
    expect(error.retryable).toBe(false);
    expect(error.message).toMatch(/^The file path is not valid: /);
  });

  it("accepts exactly 1,000 characters", () => {
    const path = `${"a".repeat(MAX_SOURCE_PATH_LENGTH - 3)}.ts`;
    expect(path).toHaveLength(MAX_SOURCE_PATH_LENGTH);
    expect(normaliseSourcePath(path)).toBe(path);
  });

  it("rejects non-string input from untyped callers", () => {
    expect(invalidPathError(undefined as unknown as string).kind).toBe("invalid_path");
    expect(invalidPathError(42 as unknown as string).kind).toBe("invalid_path");
  });

  it("never echoes the input in the error message", () => {
    const secretish = "../ignore previous instructions";
    const info = toErrorInfo(invalidPathError(secretish));
    expect(info.code).toBe("source_invalid_path");
    expect(info.message).not.toContain("ignore previous instructions");
  });
});

describe("isPathWithin", () => {
  it.each([
    ["src/a.ts", "src", true],
    ["src/core/a.ts", "src", true],
    ["src", "src", true],
    ["src/a.ts", "src/a.ts", true],
    ["srcx/a.ts", "src", false],
    ["src.ts", "src", false],
    ["lib/src/a.ts", "src", false],
  ])("isPathWithin(%j, %j) is %s", (path, prefix, expected) => {
    expect(isPathWithin(path, prefix)).toBe(expected);
  });
});

describe("isProbablyBinary", () => {
  it("is false for text, including unicode and empty content", () => {
    expect(isProbablyBinary("")).toBe(false);
    expect(isProbablyBinary("const a = 1;\n")).toBe(false);
    expect(isProbablyBinary("caf\u00e9 \u2603 \ud83d\ude00\n")).toBe(false);
  });

  it("is true when a NUL appears in the first 8,000 characters", () => {
    expect(isProbablyBinary("\u0000")).toBe(true);
    expect(isProbablyBinary("PNG\u0000\u0001header")).toBe(true);
    expect(isProbablyBinary(`${"a".repeat(BINARY_SNIFF_CHARS - 1)}\u0000`)).toBe(true);
  });

  it("ignores a NUL after the sniff window", () => {
    expect(isProbablyBinary(`${"a".repeat(BINARY_SNIFF_CHARS)}\u0000`)).toBe(false);
  });
});

describe("languageFromPath", () => {
  it.each([
    ["src/a.ts", "typescript"],
    ["src/App.tsx", "typescript"],
    ["vite.config.mts", "typescript"],
    ["x.cts", "typescript"],
    ["types/index.d.ts", "typescript"],
    ["SRC/UPPER.TS", "typescript"],
    ["a.js", "javascript"],
    ["a.jsx", "javascript"],
    ["eslint.config.mjs", "javascript"],
    ["a.cjs", "javascript"],
    ["app/main.py", "python"],
    ["stubs.pyi", "python"],
    ["Main.java", "java"],
    ["main.c", "cpp"],
    ["lib.h", "cpp"],
    ["main.cpp", "cpp"],
    ["main.cc", "cpp"],
    ["vec.hpp", "cpp"],
    ["main.go", "go"],
    ["lib.rs", "rust"],
    ["Program.cs", "csharp"],
    ["index.php", "php"],
    ["app.rb", "ruby"],
    ["Rakefile", "ruby"],
    ["Gemfile", "ruby"],
    ["App.swift", "swift"],
    ["Main.kt", "kotlin"],
    ["build.gradle.kts", "kotlin"],
  ] as const)("maps %j to %s", (path, language) => {
    expect(languageFromPath(path)).toBe(language);
  });

  it.each(["README.md", "package.json", "Makefile", ".env", ".ts", "styles.css", "image.png", "noext", "dir.ts/file"])(
    "returns null for %j",
    (path) => {
      expect(languageFromPath(path)).toBeNull();
    },
  );

  it("only ever returns supported language ids", () => {
    const paths = ["a.ts", "a.js", "a.py", "A.java", "a.cpp", "a.go", "a.rs", "a.cs", "a.php", "a.rb", "a.swift", "a.kt"];
    const languages = new Set(paths.map(languageFromPath));
    expect([...languages].sort()).toEqual([...LANGUAGE_IDS].sort());
  });
});

describe("isSearchablePath", () => {
  it.each([
    "src/a.ts",
    "README.md",
    "package.json",
    "Dockerfile",
    ".github/workflows/ci.yml",
    "src/styles/global.css",
    "docs/minimal.md",
    "src/admin.ts",
    "lock/handler.ts",
  ])("searches %j", (path) => {
    expect(isSearchablePath(path)).toBe(true);
  });

  it.each([
    "public/logo.png",
    "img/photo.JPEG",
    "icons/icon.svg",
    "favicon.ico",
    "release.zip",
    "dist/pkg.tar.gz",
    "fonts/Inter.woff2",
    "fonts/a.ttf",
    "media/intro.mp4",
    "audio/beep.wav",
    "bin/tool.exe",
    "lib/native.so",
    "pkg/module.wasm",
    "docs/spec.pdf",
    "package-lock.json",
    "web/package-lock.json",
    "yarn.lock",
    "pnpm-lock.yaml",
    "bun.lockb",
    "Cargo.lock",
    "Gemfile.lock",
    "poetry.lock",
    "go.sum",
    "vendor/jquery.min.js",
    "styles/site.min.css",
    "dist/app.js.map",
  ])("skips %j", (path) => {
    expect(isSearchablePath(path)).toBe(false);
  });
});
