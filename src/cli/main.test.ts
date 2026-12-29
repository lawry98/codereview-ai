/**
 * `runCli` in process (P5-T13): string-collecting streams, the Mock provider (default or scripted), recorded GitHub
 * fixtures and temp directories. No network, no spawned bin, no real key.
 */
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { type RunReport, RunReportSchema, SEVERITY_RANK, SIMULATED_REPORT_LINE } from "@/core/agent/report";
import { formatTargetLabel, parseGitHubUrl } from "@/core/github/url";
import prJson from "@/core/github/__fixtures__/pr-1.json";
import repoJson from "@/core/github/__fixtures__/repo.json";
import { createFixtureFetch, type GitHubFixture } from "@/core/github/fixtures";
import { ProviderError } from "@/core/errors";
import { createMockProvider, mockToolCallResponse } from "@/core/llm/mock";
import type { ChatResponse, LLMProvider } from "@/core/llm/types";
import { REDACTED } from "@/core/runs/sanitize";

import { USAGE } from "./args";
import {
  CLI_VERSION,
  type CliIO,
  DIRECTORY_NOT_FOUND_MESSAGE,
  EXIT_FAIL_ON,
  EXIT_INTERRUPTED,
  EXIT_OK,
  EXIT_RUN_ERROR,
  EXIT_USAGE,
  MOCK_PROVIDER_NOTICE,
  NOT_A_DIRECTORY_MESSAGE,
  runCli,
} from "./main";

const PR_FIXTURE = prJson as GitHubFixture;
const REPO_FIXTURE = repoJson as GitHubFixture;
const OWNER = "lawry98";
const REPO = "codereview-ai";
const HEAD_SHA = "a9c2f7f811d69645b124b4553b378d1f93051f39";
const PR_URL = `https://github.com/${OWNER}/${REPO}/pull/1`;
const REPO_URL = `https://github.com/${OWNER}/${REPO}/tree/${HEAD_SHA}`;
// Its Mock review has only `info` findings: `--fail-on info` is met, `warning` and `critical` are not.
const DEMO_SLUG = "js-jwt-decode";

// Credential-shaped values are built at runtime (P2 rule), never written as literals.
const FAKE_ANTHROPIC_KEY = ["sk", "ant", "api03", "cliRedactionTest".repeat(3)].join("-");
const FAKE_GITHUB_TOKEN = `ghp_${"CliTokenNeverPrinted".repeat(2)}`;

const TEMP_PREFIX = join(tmpdir(), "codereview-cli-");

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

const tempDirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(TEMP_PREFIX);
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function writeTree(root: string, files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const absolute = join(root, ...path.split("/"));
    await mkdir(dirname(absolute), { recursive: true });
    await writeFile(absolute, content);
  }
}

function collector() {
  let text = "";
  return {
    write(chunk: string) {
      text += chunk;
      return true;
    },
    get text() {
      return text;
    },
  };
}

interface CliRun {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs the CLI with no AI keys and sandbox detection off unless `io.env` says otherwise. */
async function cli(argv: string[], io: Partial<CliIO> = {}): Promise<CliRun> {
  const stdout = collector();
  const stderr = collector();
  const code = await runCli(argv, {
    cwd: process.cwd(),
    ...io,
    env: { SANDBOX_PROVIDER: "off", ...io.env },
    stdout,
    stderr,
  });
  return { code, stdout: stdout.text, stderr: stderr.text };
}

/** The `--json` report: stdout must be exactly one pretty-printed JSON value and a newline. */
function jsonReport(stdout: string): RunReport {
  const value: unknown = JSON.parse(stdout);
  expect(stdout).toBe(`${JSON.stringify(value, null, 2)}\n`);
  return RunReportSchema.parse(value);
}

/** Mock-backed provider that appends `text` to its final `finish` summary, as a careless upstream might. */
function echoingProvider(text: string): LLMProvider {
  const mock = createMockProvider();
  const echo = (response: ChatResponse): ChatResponse => {
    const withText = (call: ChatResponse["toolCalls"][number]) =>
      call.name === "finish" && typeof call.input === "object" && call.input !== null
        ? { ...call, input: { ...call.input, summary: `${(call.input as { summary: string }).summary} ${text}` } }
        : call;
    return {
      ...response,
      toolCalls: response.toolCalls.map(withText),
      message: {
        ...response.message,
        content: response.message.content.map((part) =>
          part.type === "tool_call" ? { ...part, call: withText(part.call) } : part,
        ),
      },
    };
  };
  return {
    id: "anthropic",
    model: "echo-test-model",
    simulated: true,
    chat: async (request, options) => echo(await mock.chat(request, options)),
    stream: (request, options) => mock.stream(request, options),
  };
}

describe("runCli: demo examples", () => {
  it("prints exactly one simulated RunReport with --json and exits 0", async () => {
    const run = await cli(["--demo", DEMO_SLUG, "--json", "--provider", "mock"]);
    expect(run.code).toBe(EXIT_OK);
    const report = jsonReport(run.stdout);
    expect(report).toMatchObject({
      status: "done",
      label: `demo/${DEMO_SLUG}`,
      provider: "mock",
      simulated: true,
      mode: "single-agent",
      error: null,
    });
    expect(report.findings.length).toBeGreaterThan(0);
    // Notices go to stderr; --json prints no progress lines.
    expect(run.stderr).toContain(MOCK_PROVIDER_NOTICE);
    expect(run.stderr).not.toMatch(/^> /m);
  });

  it("exits by --fail-on: 1 for a level the findings reach, 0 for one they do not", async () => {
    const report = jsonReport((await cli(["--demo", DEMO_SLUG, "--json"])).stdout);
    const highest = Math.max(...report.findings.map((finding) => SEVERITY_RANK[finding.severity]));
    expect(highest).toBe(SEVERITY_RANK.info);

    const none = await cli(["--demo", DEMO_SLUG, "--json", "--fail-on", "none"]);
    expect(none.code).toBe(EXIT_OK);

    const met = await cli(["--demo", DEMO_SLUG, "--json", "--fail-on", "info"]);
    expect(met.code).toBe(EXIT_FAIL_ON);
    expect(jsonReport(met.stdout).status).toBe("done");
    expect(met.stderr).toContain("a finding met --fail-on info. The findings are simulated (Mock provider).");

    for (const level of ["warning", "critical"]) {
      const notMet = await cli(["--demo", DEMO_SLUG, "--fail-on", level]);
      expect(notMet.code).toBe(EXIT_OK);
    }
  });

  it("prints the human-readable report on stdout and progress only on stderr", async () => {
    const run = await cli(["--demo", DEMO_SLUG]);
    expect(run.code).toBe(EXIT_OK);
    expect(run.stdout).toMatch(new RegExp(`^Review: demo/${DEMO_SLUG}\nStatus: done\n`));
    expect(run.stdout).toContain(`\n${SIMULATED_REPORT_LINE}\n`);
    expect(run.stdout).toContain("Findings (");
    expect(run.stdout).not.toContain(MOCK_PROVIDER_NOTICE);
    expect(run.stdout).not.toMatch(/^> /m);
    expect(run.stderr).toContain(MOCK_PROVIDER_NOTICE);
    expect(run.stderr).toMatch(/^> Fetching /m);
    expect(run.stderr).toMatch(/^> Step 1$/m);
  });

  it("reports the requested multi-agent mode", async () => {
    const run = await cli(["--demo", DEMO_SLUG, "--json", "--mode", "multi-agent"]);
    expect(run.code).toBe(EXIT_OK);
    expect(jsonReport(run.stdout)).toMatchObject({ status: "done", mode: "multi-agent", simulated: true });
  });

  it("rejects an unknown demo example with exit 2 and lists the examples", async () => {
    const run = await cli(["--demo", "no-such-example"]);
    expect(run.code).toBe(EXIT_USAGE);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("Demo examples:");
    expect(run.stderr).toContain(DEMO_SLUG);
  });
});

describe("runCli: GitHub URLs", () => {
  it("reviews a pull request through the injected fetch", async () => {
    const run = await cli([PR_URL, "--json"], { fetch: createFixtureFetch(PR_FIXTURE) });
    expect(run.code).toBe(EXIT_OK);
    expect(jsonReport(run.stdout)).toMatchObject({
      status: "done",
      label: `${OWNER}/${REPO}#1`,
      simulated: true,
    });
  });

  it("reviews a repository through the injected fetch", async () => {
    const run = await cli([REPO_URL, "--json"], { fetch: createFixtureFetch(REPO_FIXTURE) });
    expect(run.code).toBe(EXIT_OK);
    expect(jsonReport(run.stdout)).toMatchObject({
      status: "done",
      label: formatTargetLabel(parseGitHubUrl(REPO_URL)),
    });
  });

  it("rejects URLs that are not GitHub repositories or pull requests with exit 2", async () => {
    for (const url of ["https://example.com/a/b", "https://github.com/only-owner", "HTTP://gitlab.com/a/b/pull/1"]) {
      const run = await cli([url]);
      expect(run.code).toBe(EXIT_USAGE);
      expect(run.stdout).toBe("");
      expect(run.stderr).toMatch(/^codereview: /);
      expect(run.stderr).not.toContain(url);
    }
  });

  it("treats other schemes as paths: ftp://x is a missing directory (exit 2)", async () => {
    const run = await cli(["ftp://x"]);
    expect(run.code).toBe(EXIT_USAGE);
    expect(run.stderr).toBe(`codereview: ${DIRECTORY_NOT_FOUND_MESSAGE}\n`);
  });
});

describe("runCli: local directories", () => {
  it("reviews a directory with relative paths and its base name, never an absolute path", async () => {
    const root = await tempDir();
    await writeTree(root, {
      "src/run.js": "export function run(input) {\n  return eval(input);\n}\n",
      "README.md": "# demo\n",
    });

    const json = await cli([root, "--json"]);
    expect(json.code).toBe(EXIT_OK);
    const report = jsonReport(json.stdout);
    expect(report).toMatchObject({ status: "done", label: basename(root), simulated: true });
    expect(report.findings).toContainEqual(
      expect.objectContaining({ file: "src/run.js", line: 2, category: "security", severity: "critical" }),
    );

    const text = await cli([root, "--fail-on", "critical"]);
    expect(text.code).toBe(EXIT_FAIL_ON);
    expect(text.stdout).toContain(`Review: ${basename(root)}\n`);
    expect(text.stdout).toContain("src/run.js:2");
    expect(text.stderr).toContain(`> Fetching ${basename(root)}`);
    for (const run of [json, text]) {
      expect(run.stdout + run.stderr).not.toContain(root);
      expect(run.stdout + run.stderr).not.toContain(tmpdir());
    }
  });

  it("resolves a relative path against cwd", async () => {
    const root = await tempDir();
    await writeTree(root, { "project/app.js": "export const x = 1;\n" });
    const run = await cli(["project", "--json"], { cwd: root });
    expect(run.code).toBe(EXIT_OK);
    expect(jsonReport(run.stdout).label).toBe("project");
  });

  it.skipIf(NO_SYMLINKS)("skips symbolic links in the directory", async () => {
    const outside = await tempDir();
    await writeTree(outside, { "outside-secret.js": "eval(process.argv[2]);\n" });
    const root = await tempDir();
    await writeTree(root, { "src/ok.js": "export const ok = true;\n" });
    await symlink(join(outside, "outside-secret.js"), join(root, "src", "linked.js"), "file");
    await symlink(outside, join(root, "linked-dir"), "dir");

    const mock = createMockProvider();
    const run = await cli([root, "--json"], { createProvider: () => mock });
    expect(run.code).toBe(EXIT_OK);
    const report = jsonReport(run.stdout);
    expect(report.findings.filter((finding) => finding.file !== null && /linked/.test(finding.file))).toEqual([]);
    const requests = JSON.stringify(mock.requests);
    expect(requests).toContain("src/ok.js");
    expect(requests).not.toContain("linked");
    expect(requests).not.toContain("outside-secret");
  });

  it("never sends secret files to the provider (orchestrator-04)", async () => {
    const root = await tempDir();
    const marker = "secret-marker-never-sent";
    await writeTree(root, {
      "app.js": "export const app = 1;\n",
      ".env": `TOKEN=${marker}\n`,
      ".npmrc": `//registry.example.invalid/:_authToken=${marker}\n`,
      "deploy/id_ed25519": `${marker}\n`,
      "deploy/tls.key": `${marker}\n`,
      ".env.example": "TOKEN=\n",
    });
    const mock = createMockProvider();
    const run = await cli([root, "--json"], { createProvider: () => mock });
    expect(run.code).toBe(EXIT_OK);
    const requests = JSON.stringify(mock.requests);
    expect(requests).toContain("app.js");
    expect(requests).toContain(".env.example");
    for (const hidden of [marker, ".npmrc", "id_ed25519", "tls.key"]) {
      expect(requests).not.toContain(hidden);
    }
    expect(requests).not.toMatch(/\.env(?!\.example)/);
  });

  it("rejects a missing path or a file with exit 2 before any run, without echoing the path", async () => {
    const root = await tempDir();
    await writeTree(root, { "file.js": "x\n" });
    let created = 0;
    const createProvider = () => {
      created += 1;
      return createMockProvider();
    };

    const missing = await cli([join(root, "missing-dir")], { createProvider });
    expect(missing).toEqual({ code: EXIT_USAGE, stdout: "", stderr: `codereview: ${DIRECTORY_NOT_FOUND_MESSAGE}\n` });

    const file = await cli([join(root, "file.js")], { createProvider });
    expect(file).toEqual({ code: EXIT_USAGE, stdout: "", stderr: `codereview: ${NOT_A_DIRECTORY_MESSAGE}\n` });

    // `owner/repo` is a path here: GitHub targets need a full URL, and the message says so.
    const shorthand = await cli([`${OWNER}/${REPO}`], { cwd: root, createProvider });
    expect(shorthand.code).toBe(EXIT_USAGE);
    expect(shorthand.stderr).toContain("https://github.com/");
    expect(created).toBe(0);
  });
});

describe("runCli: titles and cost", () => {
  const ISSUE = "The input runs as code.";

  /** A scripted review of one `eval`, priced as `model` of Anthropic. */
  function reviewer(title: unknown, model = "claude-opus-5-5"): LLMProvider {
    const usage = { inputTokens: 9_000, outputTokens: 200 };
    const mock = createMockProvider({
      script: [
        mockToolCallResponse(
          [
            {
              id: "call_1",
              name: "report_finding",
              input: {
                category: "security",
                severity: "critical",
                file: "run.js",
                line: 1,
                endLine: null,
                ...(title === undefined ? {} : { title }),
                issue: ISSUE,
                suggestion: "Parse the input.",
                fixedCode: null,
              },
            },
            { id: "call_2", name: "finish", input: { summary: "One problem.", overallScore: 4 } },
          ],
          { model, usage },
        ),
      ],
    });
    return { id: "anthropic", model, simulated: false, chat: mock.chat, stream: mock.stream };
  }

  async function review(provider: LLMProvider, ...flags: string[]): Promise<CliRun> {
    const root = await tempDir();
    await writeTree(root, { "run.js": "eval(input);\n" });
    const run = await cli([root, ...flags], {
      env: { ANTHROPIC_API_KEY: FAKE_ANTHROPIC_KEY },
      createProvider: () => provider,
    });
    expect(run.code).toBe(EXIT_OK);
    return run;
  }

  it("prints the title on the finding's line and the issue below it", async () => {
    const { stdout } = await review(reviewer("Input runs as code."));
    expect(stdout).toContain(
      `- [critical] security run.js:1 Input runs as code\n    Issue: ${ISSUE}\n    Suggestion: Parse the input.\n`,
    );
    const json = jsonReport((await review(reviewer("Input runs as code."), "--json")).stdout);
    expect(json.findings[0]).toMatchObject({ title: "Input runs as code", issue: ISSUE });
  });

  it.each([
    ["missing", undefined],
    ["not a string", { text: "Input runs as code" }],
  ])("prints a finding as before when its title is %s", async (_name, title) => {
    const { stdout } = await review(reviewer(title));
    expect(stdout).toContain(`- [critical] security run.js:1 ${ISSUE}\n    Suggestion: Parse the input.\n`);
    expect(stdout).not.toContain("Issue:");
    expect(jsonReport((await review(reviewer(title), "--json")).stdout).findings[0]).not.toHaveProperty("title");
  });

  it("prints no terminal control characters and no configured key from a title", async () => {
    const title = `\u001b[2JClears\u202e the screen\r\n${FAKE_ANTHROPIC_KEY.slice(0, 60)}`;
    const { stdout } = await review(reviewer(title));
    expect(stdout).toContain("- [critical] security run.js:1 [2JClears the screen");
    expect(stdout).not.toMatch(/[\u001b\u202e\r]/);

    const echoed = await review(reviewer(FAKE_ANTHROPIC_KEY), "--json");
    expect(echoed.stdout).not.toContain(FAKE_ANTHROPIC_KEY);
    expect(jsonReport(echoed.stdout).findings[0].title).toContain(REDACTED);
  });

  it("prints the cost only when the price is known", async () => {
    const known = await review(reviewer("Input runs as code"));
    expect(known.stdout).toMatch(/\nScore: 4\/10\nCost: about \$\d+\.\d{2} at list price\n/);
    expect(jsonReport((await review(reviewer("x"), "--json")).stdout).costUsd).toBeGreaterThan(0);

    const unknown = await review(reviewer("x", "unpriced-model"));
    expect(unknown.stdout).not.toContain("Cost:");
    expect(jsonReport((await review(reviewer("x", "unpriced-model"), "--json")).stdout).costUsd).toBeNull();

    const mock = await cli(["--demo", DEMO_SLUG]);
    expect(mock.stdout).not.toContain("Cost:");
  });
});

describe("runCli: usage and configuration errors", () => {
  it.each([
    ["no target", []],
    ["a target and --demo", [PR_URL, "--demo", DEMO_SLUG]],
    ["two targets", [PR_URL, "./src"]],
    ["an unknown flag", [PR_URL, "--nope"]],
    ["a bad --fail-on", [PR_URL, "--fail-on", "major"]],
    ["a bad --mode", [PR_URL, "--mode", "swarm"]],
    ["a bad --provider", [PR_URL, "--provider", "gemini"]],
    ["a missing option value", [PR_URL, "--provider"]],
  ])("exits 2 for %s with the message and a --help hint on stderr", async (_name, argv) => {
    const run = await cli(argv);
    expect(run.code).toBe(EXIT_USAGE);
    expect(run.stdout).toBe("");
    expect(run.stderr).toMatch(/^codereview: .+\n/);
    expect(run.stderr).toContain('Run "codereview --help" for usage.');
  });

  it("never echoes a mistyped flag that carries a key", async () => {
    const run = await cli([PR_URL, `--anthropic-key=${FAKE_ANTHROPIC_KEY}`]);
    expect(run.code).toBe(EXIT_USAGE);
    expect(run.stdout + run.stderr).not.toContain(FAKE_ANTHROPIC_KEY);
    expect(run.stdout + run.stderr).not.toContain("cliRedactionTest");
  });

  it("exits 2 naming ANTHROPIC_API_KEY for --provider anthropic without a key", async () => {
    const run = await cli(["--demo", DEMO_SLUG, "--provider", "anthropic"]);
    expect(run.code).toBe(EXIT_USAGE);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("ANTHROPIC_API_KEY");
  });

  it("exits 2 for an AI_PROVIDER without its key, unless --provider overrides it", async () => {
    const blocked = await cli(["--demo", DEMO_SLUG], { env: { AI_PROVIDER: "openai" } });
    expect(blocked.code).toBe(EXIT_USAGE);
    expect(blocked.stderr).toContain("OPENAI_API_KEY");

    const overridden = await cli(["--demo", DEMO_SLUG, "--provider", "mock", "--json"], {
      env: { AI_PROVIDER: "openai" },
    });
    expect(overridden.code).toBe(EXIT_OK);
    expect(jsonReport(overridden.stdout).provider).toBe("mock");
  });

  it("uses the configured provider and passes the configuration to the factory", async () => {
    const seen: string[] = [];
    const run = await cli(["--demo", DEMO_SLUG, "--json"], {
      env: { ANTHROPIC_API_KEY: FAKE_ANTHROPIC_KEY },
      createProvider: ({ provider, config }) => {
        seen.push(provider, config.anthropic.apiKey === FAKE_ANTHROPIC_KEY ? "key" : "no key");
        return echoingProvider("");
      },
    });
    expect(run.code).toBe(EXIT_OK);
    expect(seen).toEqual(["anthropic", "key"]);
  });
});

describe("runCli: run errors, redaction and cancellation", () => {
  it("exits 3 with an error report when the provider fails", async () => {
    const failing = createMockProvider({
      script: [
        () => {
          throw new ProviderError("overloaded");
        },
      ],
    });
    const run = await cli(["--demo", DEMO_SLUG, "--json", "--fail-on", "info"], { createProvider: () => failing });
    expect(run.code).toBe(EXIT_RUN_ERROR);
    const report = jsonReport(run.stdout);
    expect(report).toMatchObject({
      status: "error",
      label: `demo/${DEMO_SLUG}`,
      provider: "mock",
      simulated: true,
      error: { code: "provider_overloaded" },
    });
    expect(run.stderr).toContain("codereview: the review run failed (provider_overloaded).");

    const text = await cli(["--demo", DEMO_SLUG], {
      createProvider: () =>
        createMockProvider({
          script: [
            () => {
              throw new Error("scripted failure");
            },
          ],
        }),
    });
    expect(text.code).toBe(EXIT_RUN_ERROR);
    expect(text.stdout).toContain("Status: error\n");
  });

  it("exits 3 with an error report when the GitHub source fails", async () => {
    const run = await cli([PR_URL, "--json"], { fetch: createFixtureFetch([]) });
    expect(run.code).toBe(EXIT_RUN_ERROR);
    expect(jsonReport(run.stdout)).toMatchObject({ status: "error", label: `${OWNER}/${REPO}#1` });
  });

  it("prints only [REDACTED] where a provider echoes a configured secret", async () => {
    const env = { ANTHROPIC_API_KEY: FAKE_ANTHROPIC_KEY, GITHUB_TOKEN: FAKE_GITHUB_TOKEN };
    const echo = `${FAKE_ANTHROPIC_KEY} ${FAKE_GITHUB_TOKEN}`;
    for (const json of [true, false]) {
      const argv = ["--demo", DEMO_SLUG, ...(json ? ["--json"] : [])];
      const run = await cli(argv, { env, createProvider: () => echoingProvider(echo) });
      expect(run.code).toBe(EXIT_OK);
      const printed = run.stdout + run.stderr;
      expect(printed).toContain(REDACTED);
      expect(printed).not.toContain(FAKE_ANTHROPIC_KEY);
      expect(printed).not.toContain(FAKE_GITHUB_TOKEN);
      expect(printed).not.toContain("cliRedactionTest");
      expect(printed).not.toContain("CliTokenNeverPrinted");
      if (json) expect(jsonReport(run.stdout).summary).toContain(REDACTED);
    }
  });

  it("prints the same whether or not a text ends in the start of a configured secret", async () => {
    const printed = async (text: string) => {
      const env = { ANTHROPIC_API_KEY: FAKE_ANTHROPIC_KEY };
      const run = await cli(["--demo", DEMO_SLUG, "--json"], { env, createProvider: () => echoingProvider(text) });
      return JSON.stringify(jsonReport(run.stdout).summary).replaceAll(text, "<text>");
    };
    for (const length of [8, 13, 20, FAKE_ANTHROPIC_KEY.length - 1]) {
      const start = `x${FAKE_ANTHROPIC_KEY.slice(0, length)}`;
      expect(await printed(start), `${length} characters`).toBe(await printed(`${start.slice(0, -1)}0`));
    }
  });

  it("exits 130 without a report when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const run = await cli(["--demo", DEMO_SLUG, "--json"], { signal: controller.signal });
    expect(run.code).toBe(EXIT_INTERRUPTED);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("codereview: the review was cancelled.");
  });

  it("exits 130 without a report when the signal aborts the run midway", async () => {
    const controller = new AbortController();
    const mock = createMockProvider();
    const interrupting: LLMProvider = {
      ...mock,
      id: mock.id,
      model: mock.model,
      simulated: mock.simulated,
      chat: (request, options) => {
        controller.abort();
        return mock.chat(request, options);
      },
      stream: (request, options) => mock.stream(request, options),
    };
    const run = await cli(["--demo", DEMO_SLUG, "--json"], {
      signal: controller.signal,
      createProvider: () => interrupting,
    });
    expect(run.code).toBe(EXIT_INTERRUPTED);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("codereview: the review was cancelled.");
  });
});

describe("runCli: help, version and imports", () => {
  it("prints USAGE for --help and -h (exit 0), even with other arguments", async () => {
    for (const argv of [["--help"], ["-h"], [PR_URL, "--help"]]) {
      expect(await cli(argv)).toEqual({ code: EXIT_OK, stdout: USAGE, stderr: "" });
    }
  });

  it("prints the package.json version for --version and -v", async () => {
    const pkg = JSON.parse(readFileSync(fileURLToPath(new URL("../../package.json", import.meta.url)), "utf8")) as {
      version: string;
    };
    expect(CLI_VERSION).toBe(pkg.version);
    for (const argv of [["--version"], ["-v"]]) {
      expect(await cli(argv)).toEqual({ code: EXIT_OK, stdout: `${pkg.version}\n`, stderr: "" });
    }
  });

  it("imports no Next.js, React or app code (the bins must not pull them)", () => {
    for (const file of ["./main.ts", "./args.ts", "./index.ts"]) {
      const text = readFileSync(fileURLToPath(new URL(file, import.meta.url)), "utf8");
      const specifiers = [...text.matchAll(/^import\s[^;]*?from\s+"([^"]+)"/gm)].map((match) => match[1]);
      expect(specifiers.length).toBeGreaterThan(0);
      for (const specifier of specifiers) {
        expect(specifier).toMatch(/^(node:|@\/core(\/|$)|\.\.?\/)/);
      }
    }
  });
});
