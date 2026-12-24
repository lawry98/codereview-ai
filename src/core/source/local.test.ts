import { mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { appendFile, mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { executeAgentTool } from "../agent/tools";
import { createFindingCollector } from "../agent/findings";
import { DEFAULT_AGENT_LIMITS } from "../agent/types";
import { SourceError, type SourceErrorKind } from "../errors";
import { cachedSource } from "./cache";
import {
  createLocalSource,
  LOCAL_ENV_TEMPLATE_FILES,
  LOCAL_IGNORED_DIRS,
  LOCAL_MAX_DEPTH,
  LOCAL_MAX_ENTRIES,
  LOCAL_MAX_FILES,
  LOCAL_SECRET_EXTENSIONS,
  LOCAL_SECRET_FILES,
  LOCAL_SOURCE_REF,
  LOCAL_TEMPLATE_SUFFIXES,
} from "./local";
import { searchSource } from "./search";
import type { CodeSource } from "./types";

const TEMP_PREFIX = join(tmpdir(), "codereview-local-");

/** Symlink cases are skipped only where creating a symlink fails with EPERM (Windows without the privilege). */
function symlinksSupported(): boolean {
  const dir = mkdtempSync(TEMP_PREFIX);
  try {
    symlinkSync("missing-target", join(dir, "link"));
    return true;
  } catch (error) {
    if ((error as { code?: unknown }).code === "EPERM") return false;
    throw error;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const NO_SYMLINKS = !symlinksSupported();
const WINDOWS = process.platform === "win32";

const tempDirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(TEMP_PREFIX);
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** Writes `files` (path -> text or bytes) under `root`, creating parent directories. */
async function writeTree(root: string, files: Record<string, string | Uint8Array>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const absolute = join(root, ...path.split("/"));
    await mkdir(dirname(absolute), { recursive: true });
    await writeFile(absolute, content);
  }
}

async function treeSource(files: Record<string, string | Uint8Array>, maxFileBytes = 1_000) {
  const root = await tempDir();
  await writeTree(root, files);
  return { root, source: createLocalSource(root, { maxFileBytes }) };
}

async function paths(source: CodeSource): Promise<string[]> {
  return (await source.listFiles()).map((file) => file.path);
}

/** The `SourceError` a call rejects with; also checks the error never carries a host path or the fs error. */
async function sourceError(promise: Promise<unknown>, root?: string): Promise<SourceError> {
  const error = await promise.then(
    () => {
      throw new Error("expected the call to reject");
    },
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(SourceError);
  const sourceErr = error as SourceError;
  expect(sourceErr.cause).toBeUndefined();
  if (root !== undefined) {
    expect(sourceErr.message).not.toContain(root);
    expect(sourceErr.message).not.toContain(tmpdir());
  }
  return sourceErr;
}

async function errorKind(promise: Promise<unknown>, root?: string): Promise<SourceErrorKind> {
  return (await sourceError(promise, root)).kind;
}

describe("local source constants", () => {
  it("exports the documented defaults", () => {
    expect(LOCAL_SOURCE_REF).toBe("working-tree");
    expect(LOCAL_MAX_FILES).toBe(5_000);
    expect(LOCAL_MAX_DEPTH).toBe(32);
    expect(LOCAL_MAX_ENTRIES).toBe(100_000);
    expect(LOCAL_IGNORED_DIRS).toEqual([
      ".git",
      "node_modules",
      ".next",
      "dist",
      "build",
      "out",
      "coverage",
      ".venv",
      "venv",
      "__pycache__",
      ".turbo",
      ".cache",
    ]);
    expect(LOCAL_ENV_TEMPLATE_FILES).toEqual([".env.example", ".env.sample", ".env.template"]);
  });

  it("exports the secret-file skip lists (orchestrator-04)", () => {
    expect(LOCAL_SECRET_FILES).toEqual([
      ".npmrc",
      ".pypirc",
      ".netrc",
      ".git-credentials",
      "id_rsa",
      "id_dsa",
      "id_ecdsa",
      "id_ed25519",
      "id_ecdsa_sk",
      "id_ed25519_sk",
    ]);
    expect(LOCAL_SECRET_EXTENSIONS).toEqual([".pem", ".key", ".p12", ".pfx"]);
    expect(LOCAL_TEMPLATE_SUFFIXES).toEqual([".example", ".sample", ".template"]);
    // The `.env` templates are the `.env` cases of the general template suffixes.
    for (const template of LOCAL_ENV_TEMPLATE_FILES) {
      expect(LOCAL_TEMPLATE_SUFFIXES.some((suffix) => template === `.env${suffix}`)).toBe(true);
    }
  });

  it("is Node-only, imports no SDK and stays out of the core barrel (P5-plan-01)", () => {
    const text = readFileSync(fileURLToPath(new URL("./local.ts", import.meta.url)), "utf8");
    const specifiers = [...text.matchAll(/^import\s[^;]*?from\s+"([^"]+)"/gm)].map((match) => match[1]);
    expect(specifiers.filter((specifier) => !specifier.startsWith("."))).toEqual([
      "node:fs",
      "node:fs/promises",
      "node:path",
    ]);
    const barrel = readFileSync(fileURLToPath(new URL("../index.ts", import.meta.url)), "utf8");
    // Comments may mention it; no import or re-export may name it.
    expect(barrel).not.toMatch(/(?:from|import)\s*\(?\s*["'][^"']*source\/local["']/);
  });
});

describe("createLocalSource: info and listing", () => {
  it("lists nested files in sorted path order with their byte sizes", async () => {
    const { source } = await treeSource({
      "b.ts": "bb",
      "a/z.ts": "z",
      "a-c.ts": "abc",
      "a.ts": "",
      "B.md": "x",
      "src/deep/x.py": "print(1)\n",
      "é.ts": "é",
    });
    const listed = await source.listFiles();
    expect(listed).toEqual([
      { path: "B.md", size: 1 },
      { path: "a-c.ts", size: 3 },
      { path: "a.ts", size: 0 },
      { path: "a/z.ts", size: 1 },
      { path: "b.ts", size: 2 },
      { path: "src/deep/x.py", size: 9 },
      { path: "é.ts", size: 2 },
    ]);
    const sorted = listed.map((file) => file.path).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    expect(listed.map((file) => file.path)).toEqual(sorted);
  });

  it("describes the directory by its base name, never its path", async () => {
    const { root, source } = await treeSource({ "a.ts": "x" });
    expect(source.kind).toBe("local");
    const info = await source.info();
    expect(info).toEqual({
      kind: "local",
      label: basename(root),
      title: null,
      description: null,
      ref: LOCAL_SOURCE_REF,
      baseRef: null,
      url: null,
    });
    expect(JSON.stringify(info)).not.toContain(tmpdir());
    expect(await source.changedFiles()).toBeNull();
  });

  it.skipIf(NO_SYMLINKS)("labels a root given through a symlink with the real directory's name", async () => {
    const parent = await tempDir();
    await mkdir(join(parent, "project"));
    await writeFile(join(parent, "project", "a.ts"), "x");
    await symlink(join(parent, "project"), join(parent, "alias"), "dir");
    const source = createLocalSource(join(parent, "alias"), { maxFileBytes: 100 });
    expect((await source.info()).label).toBe("project");
    expect(await paths(source)).toEqual(["a.ts"]);
    expect((await source.readFile("a.ts")).content).toBe("x");
  });

  it.skipIf(NO_SYMLINKS)("refuses to list a root swapped for a symlink after it was resolved", async () => {
    const parent = await tempDir();
    await writeTree(parent, { "project/a.ts": "a", "elsewhere/secret.ts": "s" });
    const source = createLocalSource(join(parent, "project"), { maxFileBytes: 100 });
    expect((await source.info()).label).toBe("project");
    await rename(join(parent, "project"), join(parent, "moved"));
    await symlink(join(parent, "elsewhere"), join(parent, "project"), "dir");
    const error = await sourceError(source.listFiles(), parent);
    expect(error.kind).toBe("unavailable");
    expect(error.message).toBe("The directory could not be read.");
  });

  it.skipIf(WINDOWS)("labels the filesystem root 'local' (info only, no walk)", async () => {
    const info = await createLocalSource("/", { maxFileBytes: 100 }).info();
    expect(info.label).toBe("local");
  });

  it("skips .git, dependency, build, cache and virtualenv directories at any depth", async () => {
    const { root, source } = await treeSource({
      ".git/config": '[remote "origin"]\n\turl = https://user:placeholder@example.invalid/o/r.git\n',
      ".git/HEAD": "ref: refs/heads/main\n",
      ".GIT/config": "case-insensitive filesystems treat this as the git directory\n",
      "worktree/.git": "gitdir: /somewhere/else\n",
      "worktree/src/w.ts": "w",
      "node_modules/pkg/index.js": "module.exports = 1;\n",
      "packages/app/dist/bundle.js": "bundle",
      "packages/app/node_modules/x/y.js": "y",
      "packages/app/src/index.ts": "export {};\n",
      ".next/server.js": "n",
      "build/out.js": "b",
      "out/page.html": "o",
      "coverage/lcov.info": "c",
      ".venv/lib/site.py": "v",
      "venv/lib/site.py": "v",
      "pkg/__pycache__/m.cpython-312.pyc": "p",
      ".turbo/cache.json": "t",
      ".cache/data": "c",
      ".github/workflows/ci.yml": "on: push\n",
      "docs/build": "a regular file named like an ignored directory is listed",
    });
    expect(await paths(source)).toEqual([
      ".github/workflows/ci.yml",
      "docs/build",
      "packages/app/src/index.ts",
      "worktree/src/w.ts",
    ]);
    expect(await errorKind(source.readFile(".git/config"), root)).toBe("not_found");
    expect(await errorKind(source.readFile("worktree/.git"), root)).toBe("not_found");
    expect(await errorKind(source.readFile("node_modules/pkg/index.js"), root)).toBe("not_found");
  });

  it("skips .env secret files but lists their templates", async () => {
    const { root, source } = await treeSource({
      ".env": "API_KEY=placeholder\n",
      ".env.local": "API_KEY=placeholder\n",
      ".ENV.production": "API_KEY=placeholder\n",
      "app/.env.test": "API_KEY=placeholder\n",
      ".env.example": "API_KEY=\n",
      ".env.sample": "API_KEY=\n",
      ".env.template": "API_KEY=\n",
      "env.ts": "export const env = process.env;\n",
      "app/main.ts": "x",
    });
    expect(await paths(source)).toEqual([".env.example", ".env.sample", ".env.template", "app/main.ts", "env.ts"]);
    expect(await errorKind(source.readFile(".env"), root)).toBe("not_found");
    expect(await errorKind(source.readFile("app/.env.test"), root)).toBe("not_found");
  });

  it("skips credential files, private SSH keys and key or certificate bundles (orchestrator-04)", async () => {
    const { root, source } = await treeSource({
      ".npmrc": "//registry.example.invalid/:_authToken=placeholder\n",
      ".pypirc": "[pypi]\npassword = placeholder\n",
      ".netrc": "machine example.invalid login user password placeholder\n",
      ".git-credentials": "https://user:placeholder@example.invalid\n",
      "pkg/.NpmRC": "placeholder\n",
      "home/.ssh/id_rsa": "placeholder\n",
      "home/.ssh/id_dsa": "placeholder\n",
      "home/.ssh/id_ecdsa": "placeholder\n",
      "home/.ssh/ID_ED25519": "placeholder\n",
      "home/.ssh/id_ecdsa_sk": "placeholder\n",
      "home/.ssh/id_ed25519_sk": "placeholder\n",
      "home/.ssh/id_rsa.pub": "ssh-rsa placeholder\n",
      "certs/server.pem": "placeholder\n",
      "certs/tls.key": "placeholder\n",
      "certs/client.p12": "placeholder\n",
      "certs/client.PFX": "placeholder\n",
      "certs/CA.Pem": "placeholder\n",
      "certs/.pem": "placeholder\n",
      "src/keys.ts": "export const keys = [];\n",
      "src/monkey": "not a key\n",
      "src/pem.ts": "export const pem = '';\n",
      "docs/id_rsa.md": "How to make an SSH key.\n",
    });
    expect(await paths(source)).toEqual([
      "docs/id_rsa.md",
      "home/.ssh/id_rsa.pub",
      "src/keys.ts",
      "src/monkey",
      "src/pem.ts",
    ]);
    for (const skipped of [".npmrc", ".git-credentials", "home/.ssh/id_rsa", "certs/tls.key", "certs/client.PFX"]) {
      expect(await errorKind(source.readFile(skipped), root)).toBe("not_found");
    }
  });

  it("lists templates of secret files and walks directories with secret-file names", async () => {
    const { source } = await treeSource({
      ".npmrc.example": "//registry.example.invalid/:_authToken=${NPM_TOKEN}\n",
      ".pypirc.sample": "[pypi]\n",
      ".netrc.TEMPLATE": "machine example.invalid\n",
      ".env.local.example": "API_KEY=\n",
      "certs/server.pem.template": "placeholder\n",
      "certs/tls.key.sample": "placeholder\n",
      "keys/id_ed25519.example": "placeholder\n",
      // Only files are skipped: a directory named like a secret file is walked (as for `.env`, P5-BV1-03).
      "bundle.pem/readme.md": "x",
      "id_rsa/readme.md": "x",
    });
    expect(await paths(source)).toEqual([
      ".env.local.example",
      ".netrc.TEMPLATE",
      ".npmrc.example",
      ".pypirc.sample",
      "bundle.pem/readme.md",
      "certs/server.pem.template",
      "certs/tls.key.sample",
      "id_rsa/readme.md",
      "keys/id_ed25519.example",
    ]);
    expect((await source.readFile(".npmrc.example")).content).toContain("${NPM_TOKEN}");
  });

  it.skipIf(NO_SYMLINKS)("never lists or reads through symlinks to files or directories", async () => {
    const outside = await tempDir();
    await writeTree(outside, { "secret.txt": "outside secret", "dir/inner.ts": "outside" });
    const { root, source } = await treeSource({ "real.ts": "real", "sub/a.ts": "a" });
    await symlink(join(outside, "secret.txt"), join(root, "link-out.ts"), "file");
    await symlink("real.ts", join(root, "link-in.ts"), "file");
    await symlink(join(outside, "dir"), join(root, "linked-dir"), "dir");
    await symlink("sub", join(root, "inner-link"), "dir");
    await symlink("missing", join(root, "dangling.ts"), "file");
    await symlink("loop-b", join(root, "loop-a"), "file");
    await symlink("loop-a", join(root, "loop-b"), "file");

    expect(await paths(source)).toEqual(["real.ts", "sub/a.ts"]);
    const unlisted = ["link-out.ts", "link-in.ts", "linked-dir/inner.ts", "inner-link/a.ts", "dangling.ts", "loop-a"];
    for (const path of unlisted) {
      expect(await errorKind(source.readFile(path), root)).toBe("not_found");
    }
  });

  it.skipIf(WINDOWS)("skips special files such as sockets", async () => {
    const { source, root } = await treeSource({ "a.ts": "a" });
    const server = createServer();
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(join(root, "app.sock"), () => resolve());
    });
    try {
      expect(await paths(source)).toEqual(["a.ts"]);
      expect(await errorKind(source.readFile("app.sock"), root)).toBe("not_found");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it.skipIf(WINDOWS)("skips names normaliseSourcePath rejects, and everything under such a directory", async () => {
    const { source } = await treeSource({
      "back\\slash.ts": "x",
      "new\nline.ts": "x",
      "tab\there.ts": "x",
      "bad\\dir/inner.ts": "x",
      "ok.ts": "x",
    });
    expect(await paths(source)).toEqual(["ok.ts"]);
  });

  it("memoises the listing and returns copies", async () => {
    const { root, source } = await treeSource({ "a.ts": "a" });
    const first = await source.listFiles();
    first[0]!.path = "mutated.ts";
    first.push({ path: "added.ts", size: 1 });
    await writeFile(join(root, "later.ts"), "later");
    expect(await source.listFiles()).toEqual([{ path: "a.ts", size: 1 }]);
    expect(await errorKind(source.readFile("later.ts"), root)).toBe("not_found");
    expect(await errorKind(source.readFile("added.ts"), root)).toBe("not_found");
  });
});

describe("createLocalSource: caps", () => {
  it("stops at maxFiles, keeping the first files in sorted order", async () => {
    const root = await tempDir();
    await writeTree(root, { "b.ts": "b", "a/z.ts": "z", "a-c.ts": "c", "c.ts": "c", "a/a.ts": "a" });
    const source = createLocalSource(root, { maxFileBytes: 100, maxFiles: 3 });
    expect(await paths(source)).toEqual(["a-c.ts", "a/a.ts", "a/z.ts"]);
    expect(await errorKind(source.readFile("b.ts"), root)).toBe("not_found");
  });

  it("enters directories only down to maxDepth (the root is level 0)", async () => {
    const root = await tempDir();
    await writeTree(root, { "a.ts": "a", "d1/b.ts": "b", "d1/d2/c.ts": "c", "d1/d2/d3/d.ts": "d" });
    expect(await paths(createLocalSource(root, { maxFileBytes: 100, maxDepth: 0 }))).toEqual(["a.ts"]);
    expect(await paths(createLocalSource(root, { maxFileBytes: 100, maxDepth: 1 }))).toEqual(["a.ts", "d1/b.ts"]);
    expect(await paths(createLocalSource(root, { maxFileBytes: 100, maxDepth: 2 }))).toEqual([
      "a.ts",
      "d1/b.ts",
      "d1/d2/c.ts",
    ]);
  });

  it("defaults to LOCAL_MAX_DEPTH levels", async () => {
    const root = await tempDir();
    const levels = (count: number) => Array.from({ length: count }, (_, i) => `d${i}`).join("/");
    await writeTree(root, {
      [`${levels(LOCAL_MAX_DEPTH)}/deepest-listed.ts`]: "x",
      [`${levels(LOCAL_MAX_DEPTH + 1)}/too-deep.ts`]: "x",
    });
    expect(await paths(createLocalSource(root, { maxFileBytes: 100 }))).toEqual([
      `${levels(LOCAL_MAX_DEPTH)}/deepest-listed.ts`,
    ]);
  });

  it("stops after maxEntries directory entries, even when they hold no files", async () => {
    const root = await tempDir();
    await writeTree(root, { "z.ts": "z" });
    for (let i = 0; i < 5; i++) await mkdir(join(root, `empty${i}`));
    expect(await paths(createLocalSource(root, { maxFileBytes: 100, maxEntries: 5 }))).toEqual([]);
    expect(await paths(createLocalSource(root, { maxFileBytes: 100, maxEntries: 6 }))).toEqual(["z.ts"]);
  });

  it("falls back to the defaults for invalid caps and limits", async () => {
    const root = await tempDir();
    await writeTree(root, {
      "a/b.ts": "b",
      "c.ts": "c",
      "big.txt": "x".repeat(DEFAULT_AGENT_LIMITS.maxFileBytes + 1),
    });
    for (const bad of [0, -1, 1.5, Number.NaN]) {
      const source = createLocalSource(root, {
        maxFileBytes: Number.NaN,
        maxFiles: bad,
        maxEntries: bad,
        maxDepth: bad === 0 ? -1 : bad,
      });
      expect(await paths(source)).toEqual(["a/b.ts", "big.txt", "c.ts"]);
      expect(await errorKind(source.readFile("big.txt"), root)).toBe("too_large");
    }
  });
});

describe("createLocalSource: reading", () => {
  it("reads listed files as text with their byte size", async () => {
    const { source } = await treeSource({ "src/deep/x.py": "print('é')\n" });
    expect(await source.readFile("src/deep/x.py")).toEqual({
      path: "src/deep/x.py",
      content: "print('é')\n",
      size: 12,
    });
    expect((await source.readFile("./src//deep/./x.py")).path).toBe("src/deep/x.py");
  });

  it("rejects traversal, absolute and backslash paths as invalid_path", async () => {
    const { root, source } = await treeSource({ "a.ts": "a", "sub/b.ts": "b" });
    const invalid = [
      "../x",
      "../../etc/passwd",
      "sub/../../x",
      "/etc/passwd",
      join(root, "a.ts"),
      "sub\\b.ts",
      "C:\\x",
      "C:/x",
      "",
      "a\u0000.ts",
    ];
    for (const path of invalid) {
      expect(await errorKind(source.readFile(path), root)).toBe("invalid_path");
    }
  });

  it("refuses unlisted paths and directories as not_found", async () => {
    const { root, source } = await treeSource({ "a.ts": "a", "sub/b.ts": "b" });
    for (const path of ["missing.ts", "sub", "constructor", "__proto__"]) {
      const error = await sourceError(source.readFile(path), root);
      expect(error.kind).toBe("not_found");
      expect(error.message).toBe("The file was not found in this source.");
    }
  });

  it.skipIf(NO_SYMLINKS)("refuses a listed file swapped for a symlink after listing", async () => {
    const outside = await tempDir();
    await writeTree(outside, { "secret.txt": "secret" });
    const { root, source } = await treeSource({ "a.ts": "a" });
    expect(await paths(source)).toEqual(["a.ts"]);
    await rm(join(root, "a.ts"));
    await symlink(join(outside, "secret.txt"), join(root, "a.ts"), "file");
    expect(await errorKind(source.readFile("a.ts"), root)).toBe("invalid_path");
  });

  it.skipIf(NO_SYMLINKS)("refuses a listed file whose directory was swapped for a symlink", async () => {
    const outside = await tempDir();
    const { root, source } = await treeSource({ "sub/a.ts": "a", "inner/b.ts": "b" });
    expect(await paths(source)).toEqual(["inner/b.ts", "sub/a.ts"]);

    // A directory component now points outside the root (to the same content).
    await rename(join(root, "sub"), join(outside, "sub"));
    await symlink(join(outside, "sub"), join(root, "sub"), "dir");
    expect(await errorKind(source.readFile("sub/a.ts"), root)).toBe("invalid_path");

    // Or to another directory inside the root: still not the listed path.
    await rename(join(root, "inner"), join(root, "inner-real"));
    await symlink("inner-real", join(root, "inner"), "dir");
    expect(await errorKind(source.readFile("inner/b.ts"), root)).toBe("invalid_path");
  });

  it("re-checks listed files at read time", async () => {
    const { root, source } = await treeSource({ "gone.ts": "g", "now-dir.ts": "d", "parent/c.ts": "c" });
    expect(await paths(source)).toEqual(["gone.ts", "now-dir.ts", "parent/c.ts"]);

    await rm(join(root, "gone.ts"));
    expect(await errorKind(source.readFile("gone.ts"), root)).toBe("not_found");

    await rm(join(root, "now-dir.ts"));
    await mkdir(join(root, "now-dir.ts"));
    expect(await errorKind(source.readFile("now-dir.ts"), root)).toBe("invalid_path");

    await rm(join(root, "parent"), { recursive: true });
    await writeFile(join(root, "parent"), "a file where a directory was");
    expect(await errorKind(source.readFile("parent/c.ts"), root)).toBe("not_found");
  });

  it("refuses files over maxFileBytes, counting bytes, and files that grew after listing", async () => {
    const root = await tempDir();
    await writeTree(root, {
      "exact.txt": "x".repeat(10),
      "big.txt": "x".repeat(11),
      "wide.txt": "é".repeat(6),
      "grows.txt": "x",
    });
    const source = createLocalSource(root, { maxFileBytes: 10 });
    expect((await source.readFile("exact.txt")).size).toBe(10);

    const big = await sourceError(source.readFile("big.txt"), root);
    expect(big.kind).toBe("too_large");
    expect(big.message).toBe("The file is too large to read (11 bytes; the limit is 10).");
    expect(await errorKind(source.readFile("wide.txt"), root)).toBe("too_large");

    await appendFile(join(root, "grows.txt"), "x".repeat(20));
    expect(await errorKind(source.readFile("grows.txt"), root)).toBe("too_large");
  });

  it("refuses NUL bytes and invalid UTF-8 as binary", async () => {
    const { root, source } = await treeSource({
      "nul.bin": new Uint8Array([0x61, 0x00, 0x62]),
      "latin1.txt": new Uint8Array([0x63, 0x61, 0x66, 0xe9]),
      "utf16.txt": new Uint8Array([0xff, 0xfe, 0x61, 0x00]),
      "ok.txt": "fine",
    });
    expect(await paths(source)).toEqual(["latin1.txt", "nul.bin", "ok.txt", "utf16.txt"]);
    for (const path of ["nul.bin", "latin1.txt", "utf16.txt"]) {
      expect(await errorKind(source.readFile(path), root)).toBe("binary");
    }
    expect((await source.readFile("ok.txt")).content).toBe("fine");
  });

  it("answers not_found without echoing the path for a missing root or a file given as root", async () => {
    const parent = await tempDir();
    await writeFile(join(parent, "file.txt"), "x");
    for (const root of [join(parent, "missing"), join(parent, "file.txt"), ""]) {
      const source = createLocalSource(root, { maxFileBytes: 100 });
      for (const call of [source.info(), source.listFiles(), source.readFile("a.ts")]) {
        const error = await sourceError(call, parent);
        expect(error.kind).toBe("not_found");
        expect(error.message).toBe("The directory was not found.");
      }
    }
  });

  it("rejects with the abort reason when the signal is already aborted", async () => {
    const { source } = await treeSource({ "a.ts": "a" });
    const controller = new AbortController();
    const reason = new Error("stop");
    controller.abort(reason);
    const { signal } = controller;
    await expect(source.info({ signal })).rejects.toBe(reason);
    await expect(source.changedFiles({ signal })).rejects.toBe(reason);
    await expect(source.listFiles({ signal })).rejects.toBe(reason);
    await expect(source.readFile("a.ts", { signal })).rejects.toBe(reason);
    // An aborted call leaves nothing cached: the next call works.
    expect(await paths(source)).toEqual(["a.ts"]);
    expect((await source.readFile("a.ts")).content).toBe("a");
  });
});

describe("createLocalSource behind cachedSource", () => {
  async function wrapped() {
    const outside = await tempDir();
    await writeTree(outside, { "secret.ts": "// TODO outside" });
    const root = await tempDir();
    await writeTree(root, {
      "src/a.ts": "export const a = 1; // TODO tidy\n",
      "src/b.ts": "export const b = 2;\n",
      "node_modules/dep/index.js": "// TODO vendored\n",
    });
    if (!NO_SYMLINKS) await symlink(join(outside, "secret.ts"), join(root, "src", "link.ts"), "file");
    return { root, source: cachedSource(createLocalSource(root, { maxFileBytes: 1_000 }), { maxFileReads: 10 }) };
  }

  it("serves searchSource over listed files only", async () => {
    const { source } = await wrapped();
    const result = await searchSource(source, { query: "TODO" }, { maxSearchFiles: 10, maxFileBytes: 1_000 });
    expect(result.matches).toEqual([{ path: "src/a.ts", line: 1, text: "export const a = 1; // TODO tidy" }]);
    expect(result.filesScanned).toBe(2);
  });

  it("serves the agent tools", async () => {
    const { source } = await wrapped();
    const collector = createFindingCollector({
      maxFindings: 5,
      isKnownFile: async (path) => (await source.listFiles()).some((file) => file.path === path),
    });
    const ctx = {
      source,
      collector,
      limits: { maxToolResultChars: 4_000, maxFileBytes: 1_000, maxSearchFiles: 10 },
      hasDiff: false,
    };

    const listed = await executeAgentTool({ name: "list_files", input: { path: null } }, ctx);
    expect(listed.ok).toBe(true);
    expect(listed.content).toContain("src/a.ts");
    expect(listed.content).not.toContain("node_modules");
    expect(listed.content).not.toContain("link.ts");

    const read = await executeAgentTool(
      { name: "read_file", input: { path: "src/a.ts", startLine: null, endLine: null } },
      ctx,
    );
    expect(read.ok).toBe(true);
    expect(read.content).toContain("export const a = 1;");

    const refused = await executeAgentTool(
      { name: "read_file", input: { path: "../outside.ts", startLine: null, endLine: null } },
      ctx,
    );
    expect(refused.ok).toBe(false);

    const searched = await executeAgentTool({ name: "search_code", input: { query: "TODO", path: null } }, ctx);
    expect(searched.ok).toBe(true);
    expect(searched.content).toContain("src/a.ts");
    expect(searched.content).not.toContain("outside");
  });
});
