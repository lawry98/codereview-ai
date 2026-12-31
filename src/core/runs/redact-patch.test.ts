import { describe, expect, it } from "vitest";

import { getConfig, secretValues } from "../config";
import {
  buildReviewedSource,
  jsonByteLength,
  MAX_REVIEWED_PATCH_CHARS,
  MAX_REVIEWED_SOURCE_BYTES,
  ReviewedSourceSchema,
  type ReviewedFile,
  type ReviewedSource,
} from "../source/reviewed";
import { REDACTED } from "./redact";
import { redactPatch, redactReviewedSource } from "./redact-patch";

// Credential-shaped strings are assembled at runtime so the repository never contains a literal key.
const GITHUB_TOKEN = "gh" + "p_" + "a1B2c3D4e5".repeat(4);
const SERVER_SECRET = "correct-horse-battery-staple-42";
const begin = (kind = "") => `-----BEGIN ${kind}PRIVATE KEY-----`;
const end = (kind = "") => `-----END ${kind}PRIVATE KEY-----`;
/** Lines 1, 2, ... of a made-up key: 64 characters of base64 each, `+` and `/` at their ends included. */
const keyLine = (n: number) => `/${String(n).padStart(2, "0")}${"MIIEvQIBADANBgkqhkiG9w0BAQEFAASC+a/B".repeat(2)}`.slice(0, 63) + "+";
const KEY = [1, 2, 3, 4].map(keyLine);
const TAIL = "Kj9x2w==";

const patchOf = (lines: readonly string[]) => ["@@ -10,9 +10,9 @@", ...lines].join("\n");

/** Redacts and checks what must hold for every patch. */
function redact(patch: string, secrets: readonly string[] = []): string[] {
  const redacted = redactPatch(patch, secrets);
  if (redacted === null) throw new Error("expected a patch");
  const before = patch.split("\n");
  const after = redacted.split("\n");
  expect(after).toHaveLength(before.length);
  expect(after.map((line) => line[0])).toEqual(before.map((line) => line[0]));
  expect(redactPatch(redacted, secrets)).toBe(redacted);
  return after;
}

/** Expects every line of the key to be gone, and the lines around it to be as they were. */
function expectKeyGone(lines: readonly string[], keyAt: readonly number[]) {
  const redacted = redact(patchOf(lines)).slice(1);
  expect(redacted).toEqual(lines.map((line, index) => (keyAt.includes(index) ? `${line[0]}${REDACTED}` : line)));
}

describe("redactPatch", () => {
  it("leaves a patch without secrets as it is", () => {
    const patch = [
      "@@ -1,4 +1,5 @@ export function sum(a, b) {",
      " const a = 1;",
      "-const b = 2;",
      "+const b = 3;",
      "+",
      " // https://example.com/a/b?c=d&e=f",
      "",
      "\\ No newline at end of file",
      "@@ -20 +21 @@",
      "+const hash = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';",
    ].join("\n");
    expect(redactPatch(patch, [SERVER_SECRET])).toBe(patch);
    expect(redactPatch("", [])).toBe("");
  });

  it("redacts exact values and key shapes inside their lines", () => {
    expect(
      redact(patchOf([` const a = "${SERVER_SECRET}";`, `-token: ${GITHUB_TOKEN}`, "+token: process.env.TOKEN"]), [SERVER_SECRET]),
    ).toEqual(["@@ -10,9 +10,9 @@", ` const a = "${REDACTED}";`, `-token: ${REDACTED}`, "+token: process.env.TOKEN"]);
  });

  it("redacts a whole key line by line", () => {
    expectKeyGone(
      ["+const a = 1;", `+${begin("RSA ")}`, ...KEY.map((l) => `+${l}`), `+${TAIL}`, `+${end("RSA ")}`, "+const b = 2;"],
      [1, 2, 3, 4, 5, 6, 7],
    );
    expectKeyGone([` ${begin()}`, `-${KEY[0]}`, `+${KEY[1]}`, ` ${KEY[2]}`, ` ${TAIL}`, ` ${end()}`, " x()"], [0, 1, 2, 3, 4, 5]);
  });

  it.each([
    ["quotes and line breaks", (l: string) => `"${l}\\n" +`],
    ["single quotes in a list", (l: string) => `  '${l}',`],
    ["indentation", (l: string) => `      ${l}`],
    ["a comment", (l: string) => `// ${l}`],
    ["a block comment", (l: string) => ` * ${l}`],
    ["a hash comment", (l: string) => `# ${l}`],
    ["an assignment per line", (l: string) => `key += "${l}";`],
    ["Windows line ends", (l: string) => `${l}\r`],
  ])("redacts a key written with %s", (_name, wrap) => {
    const key = [begin(), ...KEY, TAIL, end()].map((l) => `+${wrap(l)}`);
    expectKeyGone(["+before()", ...key, "+after()"], key.map((_, index) => index + 1));
  });

  it("redacts headers and empty lines inside a key", () => {
    const key = [begin("RSA "), "Proc-Type: 4,ENCRYPTED", "DEK-Info: AES-256-CBC,00FF", "", ...KEY, TAIL, end("RSA ")];
    expectKeyGone([...key.map((l) => `+${l}`), "+x"], key.map((_, index) => index));
    // Also when the hunk ends before the key does.
    expectKeyGone(key.slice(0, 6).map((l) => `+${l}`), [0, 1, 2, 3, 4, 5]);
  });

  it("redacts what a hunk shows of a longer key", () => {
    const lines = (key: readonly string[]) => key.map((l) => ` ${l}`);
    // Its start, its start with the last short line, its end, and its end after a short line.
    expectKeyGone(["+x", ...lines([begin(), KEY[0], KEY[1]])], [1, 2, 3]);
    expectKeyGone(["+x", ...lines([begin(), KEY[0], TAIL])], [1, 2, 3]);
    expectKeyGone([...lines([KEY[2], KEY[3], TAIL, end()]), "+x"], [0, 1, 2, 3]);
    expectKeyGone([...lines([TAIL, end()]), "+x"], [0, 1]);
    // A piece from the middle.
    expectKeyGone([` ${KEY[0]}`, `-${KEY[1]}`, `+${KEY[2]}`, ` ${KEY[3]}`], [0, 1, 2, 3]);
  });

  it("redacts a line of a key that git repeats in the hunk header", () => {
    const [header, ...rest] = redact(`@@ -30,3 +30,3 @@ ${KEY[0].slice(1)}\n ${KEY[1]}\n-${KEY[2]}\n+${KEY[3]}`);
    expect(header).toBe(`@@ -30,3 +30,3 @@ ${REDACTED}`);
    expect(rest).toEqual([` ${REDACTED}`, `-${REDACTED}`, `+${REDACTED}`]);
    expect(redact(`@@ -1 +1 @@ const t = "${GITHUB_TOKEN}"\n x`)[0]).toBe(`@@ -1 +1 @@ const t = "${REDACTED}"`);
  });

  it("redacts a key on one line and keeps the rest of the line", () => {
    const inline = `${begin()}\\n${KEY.join("\\n")}\\n${end()}`;
    expect(redact(patchOf([`+  "private_key": "${inline}\\n",`, "+  next: 1"])).slice(1)).toEqual([
      `+  "private_key": "${REDACTED}\\n",`,
      "+  next: 1",
    ]);
  });

  it("keeps the two sides of a change apart", () => {
    const lines = [` ${begin()}`, ...KEY.map((l) => `-${l}`), "+// The key is read from the environment.", ` ${end()}`, " x"];
    const redacted = redact(patchOf(lines)).slice(1);
    expect(redacted.slice(0, 5)).toEqual([` ${REDACTED}`, ...KEY.map(() => `-${REDACTED}`)]);
    expect(redacted[5]).toBe(lines[5]);
    expect(redacted.at(-1)).toBe(" x");
  });

  it("leaves code alone that only names the first and last line of a key", () => {
    const code = [
      `+  if (!pem.includes("${begin()}")) throw new Error("not a key");`,
      "+  const body = pem.split(newline).slice(1, -1).join(empty);",
      "+  return decode(body);",
      "+}",
      `+const END = "${end()}";`,
      "+export default parse;",
    ];
    const redacted = redact(patchOf(code)).slice(1);
    expect(redacted[0]).toBe(`+  if (!pem.includes("${REDACTED}")) throw new Error("not a key");`);
    expect(redacted.slice(1)).toEqual(code.slice(1));
  });

  it("leaves a public key and a list of hashes alone", () => {
    const code = ["-----BEGIN PUBLIC KEY-----", KEY[0], "-----END PUBLIC KEY-----"].map((l) => `+${l}`);
    expect(redact(patchOf(code)).slice(1)).toEqual(code);
    const hashes = ["a", "b", "c", "d"].map((c) => `+${c.repeat(64)}`);
    expect(redact(patchOf(hashes)).slice(1)).toEqual(hashes);
  });

  it("knows the single lines of a secret that has several, however its line breaks are written", () => {
    // Not a private key by its shape, so only the exact values can catch it.
    const lines = ["first-line-of-the-secret", "second-line-of-the-secret", "nineteen-chars-long"];
    for (const lineBreak of ["\n", "\r\n", "\\n"]) {
      const patch = patchOf([`+a ${lines[0]}`, `+b ${lines[1]}`, `+c ${lines[2]}`]);
      expect(redact(patch, [lines.join(lineBreak)]).slice(1)).toEqual([`+a ${REDACTED}`, `+b ${REDACTED}`, `+c ${lines[2]}`]);
    }
    // The first and last line of a configured key are the same in every key.
    const mention = patchOf([`+const END = "${end("RSA ")}";`]);
    expect(redact(mention, [[begin("RSA "), ...KEY, end("RSA ")].join("\n")]).join("\n")).toBe(mention);
  });

  it("never tells whether a line holds the start of a server secret", () => {
    const secrets = secretValues(
      getConfig({ ANTHROPIC_API_KEY: "sk-" + "ant-" + "api03-" + "Qw7Er9Ty3Ui5Op1As".repeat(3), DEMO_SIGNING_SECRET: `${SERVER_SECRET}-more` }),
    );
    expect(secrets).toHaveLength(2);
    for (const secret of secrets) {
      const starts = Array.from({ length: secret.length - 8 }, (_, i) => secret.slice(0, i + 8));
      for (const [before, after] of [["", ""], ["x", ""], ["", "\u2026"], ["x", "\u2026"]]) {
        const lines = (last: (start: string) => string) => starts.map((s) => `+${before}${last(s)}${after}`);
        const right = redact(patchOf(lines((s) => s)), secrets);
        const wrong = redact(patchOf(lines((s) => s.slice(0, -1) + (s.endsWith("a") ? "b" : "a"))), secrets);
        expect(right.map((line) => line.includes(REDACTED))).toEqual(wrong.map((line) => line.includes(REDACTED)));
      }
    }
  });

  it("is null when a line cannot keep its place", () => {
    expect(redactPatch("@@ this-is-no-hunk-header", ["@@ this-is-no-hunk-header"])).toBeNull();
  });
});

describe("redactReviewedSource", () => {
  const file = (path: string, patch: string | null, overrides: Partial<ReviewedFile> = {}): ReviewedFile => ({
    path,
    previousPath: null,
    status: "modified",
    additions: 1,
    deletions: 0,
    patch,
    omitted: patch === null ? "unavailable" : null,
    truncated: false,
    ...overrides,
  });
  const source = (files: ReviewedFile[], overrides: Partial<ReviewedSource> = {}): ReviewedSource => ({
    headSha: "3f2a9c41d0b7e6583a1c4d9e2f70b8865d1ac394",
    title: "Rotate the keys",
    files,
    moreFiles: false,
    ...overrides,
  });

  it("redacts title, paths and patches, and keeps the rest", () => {
    const before = source(
      [
        file(`src/${SERVER_SECRET}.ts`, patchOf([`+${GITHUB_TOKEN}`]), { previousPath: `old/${SERVER_SECRET}.ts`, truncated: true }),
        file("logo.png", null),
      ],
      { title: `Remove ${GITHUB_TOKEN}`, moreFiles: true },
    );
    const copy = structuredClone(before);
    const after = redactReviewedSource(before, [SERVER_SECRET]);
    expect(before).toEqual(copy);
    expect(after).toEqual({
      ...before,
      title: `Remove ${REDACTED}`,
      files: [
        { ...before.files[0], path: `src/${REDACTED}.ts`, previousPath: `old/${REDACTED}.ts`, patch: patchOf([`+${REDACTED}`]) },
        before.files[1],
      ],
    });
    expect(ReviewedSourceSchema.parse(after)).toEqual(after);
    expect(redactReviewedSource(after, [SERVER_SECRET])).toEqual(after);
    expect(redactReviewedSource(source([], { title: null }), [SERVER_SECRET])).toEqual(source([], { title: null }));
  });

  it("never tells whether a title or a path holds the start of a server secret", () => {
    for (let length = 8; length < SERVER_SECRET.length; length += 1) {
      const start = SERVER_SECRET.slice(0, length);
      for (const text of [start, `x${start}`, `${start}\u2026`]) {
        const before = source([file(text, patchOf([`+${text}`]), { previousPath: text })], { title: text });
        expect(redactReviewedSource(before, [SERVER_SECRET])).toEqual(before);
      }
    }
  });

  it("keeps title and paths within their limits when redaction makes them longer", () => {
    const short = "pw-12345";
    const path = `${"p".repeat(1_000 - short.length)}${short}`;
    const after = redactReviewedSource(
      source([file(path, null), file("a.ts", null)], { title: `${"t".repeat(200 - short.length)}${short}` }),
      [short],
    );
    expect(after.title).toBe(`${"t".repeat(190)}${REDACTED}`);
    expect(after.files.map(({ path }) => path)).toEqual(["a.ts"]);
    expect(after.moreFiles).toBe(true);
    expect(ReviewedSourceSchema.safeParse(after).success).toBe(true);
  });

  it("says why a patch had to go", () => {
    const impossible = "@@ this-is-no-hunk-header";
    // Short lines of a key grow when they are redacted.
    const grows = [begin(), KEY[0], ...Array.from({ length: 3_000 }, () => "ab=="), end()].map((l) => `+${l}`).join("\n");
    expect(grows.length).toBeLessThan(MAX_REVIEWED_PATCH_CHARS);
    const after = redactReviewedSource(source([file("a.ts", impossible), file("b.ts", grows, { truncated: true })]), [impossible]);
    expect(after.files.map(({ patch, omitted, truncated }) => ({ patch, omitted, truncated }))).toEqual([
      { patch: null, omitted: "redacted", truncated: false },
      { patch: null, omitted: "budget", truncated: false },
    ]);
  });

  it("keeps the patches within their budget when redaction makes them longer", () => {
    const grows = patchOf([begin(), KEY[0], ...Array.from({ length: 1_500 }, () => "ab=="), end()].map((l) => `+${l}`));
    const files = Array.from({ length: 20 }, (_, i) => file(`f${i}.ts`, grows));
    const built = buildReviewedSource(
      {
        kind: "github_pr",
        label: "o/r#1",
        title: null,
        description: null,
        ref: "0".repeat(40),
        baseRef: null,
        url: null,
        visibility: "public",
      },
      files,
    );
    expect(built?.files.every(({ patch }) => patch !== null)).toBe(true);
    const after = redactReviewedSource(built!, []);
    const kept = after.files.flatMap(({ patch }) => (patch === null ? [] : [jsonByteLength(patch)]));
    expect(kept.length).toBeGreaterThan(5);
    expect(kept.length).toBeLessThan(files.length);
    expect(kept.reduce((sum, bytes) => sum + bytes, 0)).toBeLessThanOrEqual(MAX_REVIEWED_SOURCE_BYTES);
    expect(ReviewedSourceSchema.safeParse(after).success).toBe(true);
  });
});
