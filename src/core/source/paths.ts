/**
 * Path and content guards shared by every `CodeSource` and the agent tools. Paths arrive from untrusted places
 * (model tool calls, PR file lists, user input), so each one goes through `normaliseSourcePath` before a source
 * looks it up; sources then read only paths their `listFiles` returned.
 *
 * SDK-free (no Node or browser APIs), so it runs anywhere core does.
 */
import { SourceError } from "../errors";
import type { LanguageId } from "../review/schema";

/** Longest path accepted by `normaliseSourcePath`. */
export const MAX_SOURCE_PATH_LENGTH = 1_000;

/** Number of leading characters `isProbablyBinary` inspects (the same window git uses). */
export const BINARY_SNIFF_CHARS = 8_000;

function invalidPath(reason: string): SourceError {
  return new SourceError("invalid_path", `The file path is not valid: ${reason}`);
}

/** True for C0 control characters (including NUL), DEL and C1 control characters. */
function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

/**
 * Normalises a repository-relative path: strips leading `./`, drops `.` segments, collapses repeated `/` and drops
 * a trailing `/` (`./a//b/` -> `a/b`).
 *
 * Throws `SourceError('invalid_path')` for an empty result, an absolute path (`/x`, `C:\x`, `C:/x`), any `..`
 * segment, a backslash, NUL or other control characters, or more than `MAX_SOURCE_PATH_LENGTH` characters.
 * Percent-encoding is not decoded (`%2e%2e` is a literal file name), and the error message never echoes the input.
 */
export function normaliseSourcePath(input: string): string {
  if (typeof input !== "string" || input.length === 0) throw invalidPath("it is empty.");
  if (input.length > MAX_SOURCE_PATH_LENGTH) {
    throw invalidPath(`it is longer than ${MAX_SOURCE_PATH_LENGTH} characters.`);
  }
  if (hasControlChar(input)) throw invalidPath("it contains control characters.");
  if (input.includes("\\")) throw invalidPath("use forward slashes (/), not backslashes.");
  if (input.startsWith("/") || /^[A-Za-z]:/.test(input)) {
    throw invalidPath("it must be relative to the repository root.");
  }

  const segments = input.split("/").filter((segment) => segment !== "" && segment !== ".");
  if (segments.includes("..")) throw invalidPath("it must not contain '..' segments.");
  if (segments.length === 0) throw invalidPath("it is empty.");
  return segments.join("/");
}

/**
 * True when `path` is `prefix` itself or lies under the directory `prefix`. Both must already be normalised;
 * used by prefix filters (`list_files`, `search_code`) so `src` matches `src/a.ts` but not `srcx/a.ts`.
 */
export function isPathWithin(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

/** Heuristic binary check: a NUL character within the first `BINARY_SNIFF_CHARS` characters. */
export function isProbablyBinary(text: string): boolean {
  return text.slice(0, BINARY_SNIFF_CHARS).includes("\u0000");
}

const LANGUAGE_BY_EXTENSION: Readonly<Record<string, LanguageId>> = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  py: "python",
  pyi: "python",
  pyw: "python",
  java: "java",
  c: "cpp",
  h: "cpp",
  cc: "cpp",
  cpp: "cpp",
  cxx: "cpp",
  "c++": "cpp",
  hh: "cpp",
  hpp: "cpp",
  hxx: "cpp",
  "h++": "cpp",
  ipp: "cpp",
  inl: "cpp",
  go: "go",
  rs: "rust",
  cs: "csharp",
  csx: "csharp",
  php: "php",
  phtml: "php",
  rb: "ruby",
  rake: "ruby",
  gemspec: "ruby",
  ru: "ruby",
  swift: "swift",
  kt: "kotlin",
  kts: "kotlin",
};

const LANGUAGE_BY_FILE_NAME: Readonly<Record<string, LanguageId>> = {
  rakefile: "ruby",
  gemfile: "ruby",
};

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** Lower-cased text after the last `.` of the file name; empty for `Makefile`, `.env` and similar. */
function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
}

/**
 * Maps a path to one of `LANGUAGE_IDS` by extension (case-insensitive) or well-known file name; null when the
 * language is not one the reviewer supports (`README.md`, `package.json`, `Makefile`).
 */
export function languageFromPath(path: string): LanguageId | null {
  const name = baseName(path);
  return LANGUAGE_BY_EXTENSION[extensionOf(name)] ?? LANGUAGE_BY_FILE_NAME[name.toLowerCase()] ?? null;
}

const UNSEARCHABLE_EXTENSIONS: ReadonlySet<string> = new Set([
  // Images
  "png", "jpg", "jpeg", "gif", "bmp", "ico", "icns", "webp", "avif", "tif", "tiff", "psd", "heic", "heif", "svg",
  // Archives and packages
  "zip", "tar", "gz", "tgz", "bz2", "xz", "zst", "7z", "rar", "jar", "war", "ear", "whl", "nupkg", "gem", "deb", "rpm",
  "dmg", "iso",
  // Fonts
  "woff", "woff2", "ttf", "otf", "eot",
  // Audio and video
  "mp3", "mp4", "m4a", "m4v", "wav", "ogg", "oga", "ogv", "webm", "mov", "avi", "mkv", "flac", "aac",
  // Compiled code, binaries and documents
  "exe", "dll", "so", "dylib", "wasm", "class", "o", "a", "lib", "bin", "pyc", "pyo", "node", "pdf",
  "sqlite", "sqlite3", "db",
  // Lockfiles (yarn.lock, Cargo.lock, poetry.lock, ...) and source maps
  "lock", "lockb", "map",
]);

const UNSEARCHABLE_FILE_NAMES: ReadonlySet<string> = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "bun.lock",
  "go.sum",
  "packages.lock.json",
  "gradle.lockfile",
]);

/**
 * False for files code search should skip: images, archives, fonts, media, compiled binaries, lockfiles,
 * minified files (`*.min.*`) and source maps (`.map`). Content-based checks (`isProbablyBinary`, size) still apply.
 */
export function isSearchablePath(path: string): boolean {
  const name = baseName(path).toLowerCase();
  if (UNSEARCHABLE_FILE_NAMES.has(name)) return false;
  if (name.includes(".min.")) return false;
  return !UNSEARCHABLE_EXTENSIONS.has(extensionOf(name));
}
