import { describe, expect, it, vi } from "vitest";

import type { Finding } from "../review/schema";
import { createFindingCollector, FINDING_SEVERITY_PENALTY, scoreFromFindings } from "./findings";

const FILES = new Set(["src/a.ts", "src/b.ts"]);

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    category: "bug",
    severity: "warning",
    file: "src/a.ts",
    line: 12,
    endLine: null,
    issue: "Loose equality",
    suggestion: "Use ===",
    fixedCode: null,
    ...overrides,
  };
}

function collector(maxFindings = 10, isKnownFile = (path: string) => FILES.has(path)) {
  return createFindingCollector({ maxFindings, isKnownFile });
}

describe("createFindingCollector", () => {
  it("assigns ids f1, f2... in insertion order and lists copies", async () => {
    const findings = collector();
    const first = await findings.add(finding());
    const second = await findings.add(finding({ file: "src/b.ts", line: 3, severity: "critical" }));

    expect(first).toEqual({ ok: true, finding: { ...finding(), id: "f1" } });
    expect(second.ok && second.finding.id).toBe("f2");
    expect(findings.size).toBe(2);
    expect(findings.list().map((item) => item.id)).toEqual(["f1", "f2"]);

    const listed = findings.list();
    listed[0].issue = "changed";
    listed.pop();
    expect(findings.list()).toHaveLength(2);
    expect(findings.list()[0].issue).toBe("Loose equality");
  });

  it("stores the normalised file path and checks the normalised path", async () => {
    const isKnownFile = vi.fn((path: string) => FILES.has(path));
    const findings = collector(10, isKnownFile);
    const result = await findings.add(finding({ file: "./src//a.ts" }));
    expect(result.ok && result.finding.file).toBe("src/a.ts");
    expect(isKnownFile).toHaveBeenCalledWith("src/a.ts");
  });

  it("accepts an async isKnownFile", async () => {
    const findings = createFindingCollector({ maxFindings: 5, isKnownFile: async (path) => path === "x.py" });
    expect((await findings.add(finding({ file: "x.py" }))).ok).toBe(true);
    expect((await findings.add(finding({ file: "y.py" }))).ok).toBe(false);
  });

  it("rejects file: null", async () => {
    const result = await collector().add(finding({ file: null }));
    expect(result).toEqual({ ok: false, reasons: [expect.stringMatching(/^file: .*must name the file/)] });
  });

  it("rejects unknown files", async () => {
    const result = await collector().add(finding({ file: "src/missing.ts" }));
    expect(result.ok).toBe(false);
    expect(!result.ok && result.reasons).toEqual([expect.stringContaining("no file with that path exists")]);
  });

  it("rejects invalid paths without calling isKnownFile and without echoing them", async () => {
    const isKnownFile = vi.fn(() => true);
    const result = await collector(10, isKnownFile).add(finding({ file: "../etc/passwd" }));
    expect(result.ok).toBe(false);
    expect(!result.ok && result.reasons[0]).toMatch(/^file: The file path is not valid/);
    expect(JSON.stringify(result)).not.toContain("passwd");
    expect(isKnownFile).not.toHaveBeenCalled();
  });

  it("rejects line: null and endLine before line", async () => {
    const findings = collector();
    const noLine = await findings.add(finding({ line: null }));
    expect(!noLine.ok && noLine.reasons).toEqual([expect.stringMatching(/^line: /)]);

    const backwards = await findings.add(finding({ line: 10, endLine: 9 }));
    expect(!backwards.ok && backwards.reasons).toEqual([expect.stringMatching(/^endLine: 9 is before line 10/)]);

    expect((await findings.add(finding({ line: 10, endLine: 10 }))).ok).toBe(true);
    expect((await findings.add(finding({ line: 20, endLine: 25 }))).ok).toBe(true);
    expect(findings.size).toBe(2);
  });

  it("lists every reason at once", async () => {
    const result = await collector().add(finding({ file: "nope.ts", line: 5, endLine: 2 }));
    expect(!result.ok && result.reasons).toHaveLength(2);
  });

  it("rejects input that fails FindingSchema", async () => {
    const result = await collector().add({ ...finding(), severity: "blocker" } as unknown as Finding);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.reasons[0]).toMatch(/^severity: /);
  });

  it("rejects duplicates by normalised file, line and case-insensitive trimmed issue", async () => {
    const findings = collector();
    expect((await findings.add(finding())).ok).toBe(true);

    const duplicate = await findings.add(
      finding({ file: "./src/a.ts", issue: "  LOOSE equality ", suggestion: "different", severity: "info" }),
    );
    expect(!duplicate.ok && duplicate.reasons).toEqual([expect.stringContaining("duplicates")]);

    expect((await findings.add(finding({ line: 13 }))).ok).toBe(true);
    expect((await findings.add(finding({ file: "src/b.ts" }))).ok).toBe(true);
    expect((await findings.add(finding({ issue: "Another problem" }))).ok).toBe(true);
    expect(findings.size).toBe(4);
  });

  it("rejects anything over the cap and does not consume ids", async () => {
    const findings = collector(2);
    await findings.add(finding({ line: 1 }));
    await findings.add(finding({ line: 2 }));
    const over = await findings.add(finding({ line: 3 }));
    expect(!over.ok && over.reasons).toEqual([expect.stringContaining("finding limit (2) has been reached")]);
    expect(findings.size).toBe(2);
  });

  it("keeps ids unique and catches duplicates across concurrent adds (shared collector)", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const findings = createFindingCollector({
      maxFindings: 3,
      isKnownFile: async () => {
        await gate;
        return true;
      },
    });
    const pending = [
      findings.add(finding({ line: 1 })),
      findings.add(finding({ line: 1 })), // duplicate of the first
      findings.add(finding({ line: 2 })),
      findings.add(finding({ line: 3 })),
      findings.add(finding({ line: 4 })), // over the cap of 3
    ];
    release();
    const results = await Promise.all(pending);
    expect(results.map((result) => result.ok)).toEqual([true, false, true, true, false]);
    expect(findings.list().map((item) => [item.id, item.line])).toEqual([
      ["f1", 1],
      ["f2", 2],
      ["f3", 3],
    ]);
  });
});

describe("scoreFromFindings", () => {
  it("is 9 when there are no findings", () => {
    expect(scoreFromFindings([])).toBe(9);
  });

  it("subtracts 3 per critical, 2 per warning and 1 per info from 10", () => {
    expect(FINDING_SEVERITY_PENALTY).toEqual({ critical: 3, warning: 2, info: 1 });
    expect(scoreFromFindings([{ severity: "info" }])).toBe(9);
    expect(scoreFromFindings([{ severity: "warning" }])).toBe(8);
    expect(scoreFromFindings([{ severity: "critical" }])).toBe(7);
    expect(scoreFromFindings([{ severity: "critical" }, { severity: "warning" }, { severity: "info" }])).toBe(4);
  });

  it("never goes below 1", () => {
    expect(scoreFromFindings(Array.from({ length: 5 }, () => ({ severity: "critical" as const })))).toBe(1);
  });
});
