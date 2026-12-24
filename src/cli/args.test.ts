import { describe, expect, it } from "vitest";

import { type CliArgs, DEFAULT_CLI_MODE, DEFAULT_FAIL_ON, parseCliArgs, USAGE } from "./args";

const PR_URL = "https://github.com/lawry98/codereview-ai/pull/1";

// Credential-shaped values are built at runtime (P2 rule), never written as literals.
const FAKE_KEY = ["sk", "ant", "api03", "cli0test".repeat(4)].join("-");

function parsed(argv: string[]): CliArgs {
  const result = parseCliArgs(argv);
  if (!result.ok) throw new Error(`expected the arguments to parse: ${result.message}`);
  return result.args;
}

function rejected(argv: string[]): string {
  const result = parseCliArgs(argv);
  if (result.ok) throw new Error("expected the arguments to be rejected");
  return result.message;
}

describe("parseCliArgs", () => {
  it("parses a target with the defaults", () => {
    expect(parsed([PR_URL])).toEqual({
      target: PR_URL,
      demo: null,
      provider: null,
      mode: "single-agent",
      json: false,
      failOn: "none",
      help: false,
      version: false,
    });
    expect(DEFAULT_CLI_MODE).toBe("single-agent");
    expect(DEFAULT_FAIL_ON).toBe("none");
  });

  it("parses every option, in separate and inline forms", () => {
    expect(
      parsed([
        "--demo",
        "ts-sql-injection",
        "--provider",
        "mock",
        "--mode",
        "multi-agent",
        "--json",
        "--fail-on",
        "warning",
      ]),
    ).toEqual({
      target: null,
      demo: "ts-sql-injection",
      provider: "mock",
      mode: "multi-agent",
      json: true,
      failOn: "warning",
      help: false,
      version: false,
    });
    expect(parsed(["./src", "--provider=openai", "--mode=single-agent", "--fail-on=critical"])).toMatchObject({
      target: "./src",
      provider: "openai",
      mode: "single-agent",
      failOn: "critical",
    });
    expect(parsed(["--json", PR_URL, "--provider", "anthropic"])).toMatchObject({
      target: PR_URL,
      provider: "anthropic",
    });
    for (const level of ["none", "info", "warning", "critical"] as const) {
      expect(parsed([PR_URL, "--fail-on", level]).failOn).toBe(level);
    }
  });

  it("accepts a path that starts with a dash after --", () => {
    expect(parsed(["--json", "--", "-odd-dir"])).toMatchObject({ target: "-odd-dir", json: true });
  });

  it("needs no target for --help or --version", () => {
    expect(parsed(["--help"])).toMatchObject({ help: true, version: false, target: null, demo: null });
    expect(parsed(["-h"]).help).toBe(true);
    expect(parsed(["--version"])).toMatchObject({ version: true, help: false });
    expect(parsed(["-v"]).version).toBe(true);
    // Help with a target (or with both a target and --demo) still parses: help wins in runCli.
    expect(parsed([PR_URL, "--help"]).help).toBe(true);
    expect(parsed([PR_URL, "--demo", "x", "-h"]).help).toBe(true);
  });

  it("requires exactly one of a target or --demo", () => {
    expect(rejected([])).toMatch(/pull request URL, repository URL or local path, or --demo <slug>/);
    expect(rejected([""])).toMatch(/or --demo <slug>/);
    expect(rejected(["   "])).toMatch(/or --demo <slug>/);
    expect(rejected([PR_URL, "--demo", "ts-sql-injection"])).toBe("Give either a target or --demo <slug>, not both.");
    expect(rejected(["--demo", ""])).toBe("--demo needs the slug of a demo example.");
    expect(rejected(["--demo", "  "])).toBe("--demo needs the slug of a demo example.");
  });

  it("rejects extra positionals, unknown options and missing or unexpected values", () => {
    expect(rejected([PR_URL, "./other"])).toMatch(/^Too many arguments\./);
    expect(rejected([PR_URL, "--nope"])).toBe("Unknown option.");
    expect(rejected([PR_URL, "-x"])).toBe("Unknown option.");
    expect(rejected([PR_URL, "--provider"])).toBe(
      "An option is missing its value, or was given a value it does not take.",
    );
    expect(rejected([PR_URL, "--json=yes"])).toBe(
      "An option is missing its value, or was given a value it does not take.",
    );
  });

  it("rejects values outside each option's choices without echoing them", () => {
    expect(rejected([PR_URL, "--provider", "gemini"])).toBe("--provider must be one of: anthropic, openai, mock.");
    expect(rejected([PR_URL, "--provider", ""])).toBe("--provider must be one of: anthropic, openai, mock.");
    expect(rejected([PR_URL, "--mode", "swarm"])).toBe("--mode must be one of: single-agent, multi-agent.");
    expect(rejected([PR_URL, "--fail-on", "error"])).toBe("--fail-on must be one of: none, info, warning, critical.");
    expect(rejected([PR_URL, "--fail-on", "WARNING"])).toBe("--fail-on must be one of: none, info, warning, critical.");
  });

  it("never echoes a mistyped flag or value that carries a key", () => {
    const attempts = [
      [PR_URL, `--api-key=${FAKE_KEY}`],
      [PR_URL, `--${FAKE_KEY}`],
      [PR_URL, "--provider", FAKE_KEY],
      [PR_URL, `--mode=${FAKE_KEY}`],
      [PR_URL, "--fail-on", FAKE_KEY],
      [PR_URL, FAKE_KEY],
      [`--json=${FAKE_KEY}`, PR_URL],
    ];
    for (const argv of attempts) {
      const message = rejected(argv);
      expect(message).not.toContain(FAKE_KEY);
      expect(message).not.toContain("cli0test");
    }
  });
});

describe("USAGE", () => {
  it("lists the targets, every flag and the exit codes", () => {
    for (const text of [
      "codereview <pr-url | repo-url | path>",
      "--demo <slug>",
      "--provider <anthropic|openai|mock>",
      "--mode <single-agent|multi-agent>",
      "--json",
      "--fail-on <none|info|warning|critical>",
      "-h, --help",
      "-v, --version",
      "ANTHROPIC_API_KEY",
      "OPENAI_API_KEY",
      "Exit codes:",
    ]) {
      expect(USAGE).toContain(text);
    }
    for (const code of ["0", "1", "2", "3", "130"]) expect(USAGE).toMatch(new RegExp(`^  ${code} +\\S`, "m"));
    expect(USAGE.endsWith("\n")).toBe(true);
  });
});
