import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, expectTypeOf, it } from "vitest";

import { toErrorInfo } from "../errors";
import { SANDBOX_KINDS, SandboxResultEventSchema, type RunEventOf } from "../events";
import {
  DEFAULT_SANDBOX_LIMITS,
  GENERIC_SANDBOX_ERROR_MESSAGE,
  isSandboxError,
  SANDBOX_ERROR_KINDS,
  SANDBOX_ERROR_MESSAGES,
  SANDBOX_PROOF_STATUSES,
  SandboxError,
  sandboxErrorMessage,
  sandboxProofStatus,
  type Sandbox,
  type SandboxAvailability,
  type SandboxKind,
  type SandboxProof,
  type SandboxProofStatus,
  type SandboxProvider,
  type SandboxRunLike,
  type SandboxRunOutcome,
} from "./types";

describe("DEFAULT_SANDBOX_LIMITS", () => {
  it("holds the documented defaults and is frozen", () => {
    expect(DEFAULT_SANDBOX_LIMITS).toEqual({
      cpus: 1,
      memoryMb: 512,
      pids: 128,
      diskMb: 64,
      commandTimeoutMs: 30_000,
      lifetimeMs: 180_000,
      maxOutputBytes: 65_536,
      maxProofs: 2,
      maxWorkspaceFiles: 60,
      maxWorkspaceBytes: 1_000_000,
    });
    expect(Object.isFrozen(DEFAULT_SANDBOX_LIMITS)).toBe(true);
    expect(() => {
      (DEFAULT_SANDBOX_LIMITS as { cpus: number }).cpus = 8;
    }).toThrow(TypeError);
  });
});

describe("contract types", () => {
  it("uses the event vocabulary for sandbox kinds", () => {
    expectTypeOf<SandboxKind>().toEqualTypeOf<(typeof SANDBOX_KINDS)[number]>();
    expectTypeOf<SandboxProvider["kind"]>().toEqualTypeOf<"docker" | "vercel">();
  });

  it("lets a fake provider implement the contract", async () => {
    const calls: string[] = [];
    const sandbox: Sandbox = {
      async writeFiles(files) {
        calls.push(`write ${files.map((file) => file.path).join(",")}`);
      },
      async run(argv, { timeoutMs }) {
        calls.push(`run ${argv.join(" ")} ${timeoutMs}`);
        return { exitCode: 1, output: "fail", durationMs: 5, timedOut: false };
      },
      async dispose() {
        calls.push("dispose");
      },
    };
    const provider: SandboxProvider = { kind: "docker", create: async () => sandbox };
    const availability: SandboxAvailability = { available: true, provider };
    if (!availability.available) throw new Error("unreachable");

    const created = await availability.provider.create({ runtime: "node", limits: { ...DEFAULT_SANDBOX_LIMITS } });
    await created.writeFiles([{ path: "a.test.js", content: "" }]);
    const result = await created.run(["node", "--test", "a.test.js"], { timeoutMs: 1_000 });
    await created.dispose();

    expect(result).toEqual({ exitCode: 1, output: "fail", durationMs: 5, timedOut: false });
    expect(calls).toEqual(["write a.test.js", "run node --test a.test.js 1000", "dispose"]);
    const off: SandboxAvailability = { available: false, reason: "Sandbox proofs are off." };
    expect(off.available).toBe(false);
  });
});

describe("SandboxError", () => {
  it("always carries the kind's fixed message, never the cause's text", () => {
    for (const kind of SANDBOX_ERROR_KINDS) {
      const cause = new Error("stderr: secret-ish detail /var/run/docker.sock");
      const error = new SandboxError(kind, { cause });
      expect(error).toBeInstanceOf(Error);
      expect(error.name).toBe("SandboxError");
      expect(error.kind).toBe(kind);
      expect(error.message).toBe(SANDBOX_ERROR_MESSAGES[kind]);
      expect(error.message).not.toContain("stderr");
      expect(error.cause).toBe(cause);
      expect(isSandboxError(error)).toBe(true);
      expect(sandboxErrorMessage(error)).toBe(SANDBOX_ERROR_MESSAGES[kind]);
    }
    expect(new SandboxError("run_failed").cause).toBeUndefined();
  });

  it("maps every other thrown value to a generic message", () => {
    expect(isSandboxError(new Error("x"))).toBe(false);
    expect(sandboxErrorMessage(new Error("token=abc"))).toBe(GENERIC_SANDBOX_ERROR_MESSAGE);
    expect(sandboxErrorMessage("boom")).toBe(GENERIC_SANDBOX_ERROR_MESSAGE);
    expect(sandboxErrorMessage(undefined)).toBe(GENERIC_SANDBOX_ERROR_MESSAGE);
  });

  it("maps to the generic internal error if one ever reaches toErrorInfo (not a CoreError: nothing leaks)", () => {
    const error = new SandboxError("run_failed", { cause: new Error("stderr: /var/run/docker.sock token=abc") });
    expect(toErrorInfo(error)).toEqual({
      code: "internal_error",
      message: "An unexpected error occurred.",
      retryable: false,
    });
  });

  it("keeps every fixed message within the sandbox_result error bound", () => {
    for (const message of [...Object.values(SANDBOX_ERROR_MESSAGES), GENERIC_SANDBOX_ERROR_MESSAGE]) {
      expect(message.length).toBeGreaterThan(0);
      expect(message.length).toBeLessThanOrEqual(300);
    }
  });
});

describe("sandboxProofStatus", () => {
  const pass: SandboxRunLike = { exitCode: 0 };
  const fail: SandboxRunLike = { exitCode: 1 };
  const killed: SandboxRunLike = { exitCode: null };
  const timedOut: SandboxRunLike = { exitCode: null, timedOut: true };
  const timedOutWithCode: SandboxRunLike = { exitCode: 1, timedOut: true };
  const errored: SandboxRunLike = { exitCode: null, error: "The sandbox could not be started." };
  const erroredWithCode: SandboxRunLike = { exitCode: 0, error: "The sandbox failed." };

  const runs = { pass, fail, killed, timedOut, timedOutWithCode, errored, erroredWithCode } as const;
  type RunName = keyof typeof runs;

  const names = [...(Object.keys(runs) as RunName[]), "none"] as const;
  // Every combination of repro and fix run (or none). Only a repro that failed with an exit code lets the fix decide.
  const afterFailedRepro: Record<RunName | "none", SandboxProofStatus> = {
    none: "reproduced",
    pass: "proven",
    fail: "fix_failed",
    killed: "reproduced",
    timedOut: "reproduced",
    timedOutWithCode: "reproduced",
    errored: "reproduced",
    erroredWithCode: "reproduced",
  };
  const table = names.flatMap((repro) =>
    names.map((fix) => {
      const status: SandboxProofStatus =
        repro === "pass" ? "not_reproduced" : repro === "fail" ? afterFailedRepro[fix] : "inconclusive";
      return [repro, fix, status] as const;
    }),
  );

  it("covers all 64 combinations", () => {
    expect(table).toHaveLength(64);
  });

  it.each(table)("repro %s, fix %s -> %s", (repro, fix, status) => {
    const reproRun = repro === "none" ? undefined : runs[repro];
    const fixRun = fix === "none" ? undefined : runs[fix];
    expect(sandboxProofStatus(reproRun, fixRun)).toBe(status);
  });

  it("treats null like a missing run and ignores the passed flag", () => {
    expect(sandboxProofStatus(null)).toBe("inconclusive");
    expect(sandboxProofStatus({ exitCode: 1 }, null)).toBe("reproduced");
    expect(sandboxProofStatus({ exitCode: 1, error: null, timedOut: null }, { exitCode: 0 })).toBe("proven");
    const lyingRepro = { exitCode: 2, passed: true };
    const lyingFix = { exitCode: 0, passed: false };
    expect(sandboxProofStatus(lyingRepro, lyingFix)).toBe("proven");
  });

  it("accepts sandbox_result events (old and new shapes)", () => {
    const envelope = { v: 1 as const, runId: "r1", ts: "2026-01-01T00:00:00.000Z", findingId: "f1" };
    const repro = SandboxResultEventSchema.parse({
      ...envelope,
      seq: 3,
      type: "sandbox_result",
      phase: "repro",
      passed: false,
      exitCode: 1,
      output: "not ok 1",
      durationMs: 40,
      language: "javascript",
      command: "node --test a.test.js",
      testPath: "a.test.js",
      testCode: "test()",
      timedOut: false,
    });
    const fix = SandboxResultEventSchema.parse({
      ...envelope,
      seq: 4,
      type: "sandbox_result",
      phase: "fix",
      passed: true,
      exitCode: 0,
      output: "ok 1",
      durationMs: 30,
    });
    expect(sandboxProofStatus(repro, fix)).toBe("proven");

    const failed = SandboxResultEventSchema.parse({
      ...envelope,
      seq: 5,
      type: "sandbox_result",
      phase: "repro",
      passed: false,
      exitCode: null,
      output: "",
      durationMs: 0,
      error: SANDBOX_ERROR_MESSAGES.create_failed,
    });
    expect(sandboxProofStatus(failed)).toBe("inconclusive");

    expectTypeOf<RunEventOf<"sandbox_result">>().toExtend<SandboxRunLike>();
    expectTypeOf<SandboxRunOutcome>().toExtend<SandboxRunLike>();
  });

  it("lists every status once", () => {
    expect(new Set(SANDBOX_PROOF_STATUSES).size).toBe(5);
    expectTypeOf<SandboxProof["status"]>().toEqualTypeOf<SandboxProofStatus | "not_testable">();
  });
});

describe("module boundaries", () => {
  it("stays SDK-free with type-only imports so client components can import it", () => {
    const text = readFileSync(fileURLToPath(new URL("./types.ts", import.meta.url)), "utf8");
    const imports = [...text.matchAll(/^import\s[^;]*?;/gm)].map((match) => match[0]);
    expect(imports.length).toBeGreaterThan(0);
    for (const statement of imports) expect(statement).toMatch(/^import type [\s\S]* from "\.\.\/events";$/);
    expect(text).not.toMatch(/^export \* from/m);
  });
});
