import { describe, expect, it } from "vitest";

import {
  buildVerifierSystemPrompt,
  buildVerifierUserPrompt,
  FINDING_VERDICT_FORMAT,
  FindingVerdictSchema,
  numberedExcerpt,
} from "../agent/verify-protocol";
import { ReviewResultSchema, type Finding } from "../review/schema";
import { normaliseTitle } from "../review/title";
import {
  buildMockReview,
  createMockProvider,
  estimateTokens,
  mockRuleCategories,
  mockTextResponse,
  mockToolCallResponse,
} from "./mock";
import {
  buildProverSystemPrompt,
  buildProverUserPrompt,
  SANDBOX_PLAN_FORMAT,
  SandboxPlanSchema,
} from "../sandbox/protocol";
import { MOCK_PROVER_DECLINE_REASON, MOCK_VERDICT_PREFIX } from "./mock-verify";
import { generateStructured } from "./structured";
import type { ChatRequest, ChatResponse, StreamEvent } from "./types";

function fenced(code: string, language: string): ChatRequest {
  return {
    system: "Review the code.",
    messages: [
      { role: "user", content: `Review this ${language} code.\n<untrusted_code language="${language}">\n${code}\n</untrusted_code>` },
    ],
  };
}

async function collect(stream: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

const VULNERABLE_JS = [
  "var total = 0;",
  "function run(input) {",
  "  const result = eval(input);",
  '  const query = "SELECT * FROM users WHERE id = " + input;',
  '  const apiKey = "sk-live-1234567890";',
  "  if (result == null) {",
  "    try { doWork(); } catch (e) {}",
  "  }",
  "  console.log(result); // TODO remove",
  "  return result;",
  "}",
].join("\n");

describe("createMockProvider", () => {
  it("identifies itself as the simulated mock model", () => {
    const provider = createMockProvider();
    expect(provider.id).toBe("mock");
    expect(provider.model).toBe("mock-1");
    expect(provider.simulated).toBe(true);
  });

  describe("scripted mode", () => {
    it("returns script entries in order across chat and stream calls, calling function entries with the request", async () => {
      const first = mockTextResponse("first");
      const seen: ChatRequest[] = [];
      const provider = createMockProvider({
        script: [
          first,
          (req) => {
            seen.push(req);
            return mockTextResponse(`echo:${String(req.messages[0].content)}`);
          },
          mockTextResponse("third"),
        ],
      });
      const req1: ChatRequest = { messages: [{ role: "user", content: "a" }] };
      const req2: ChatRequest = { messages: [{ role: "user", content: "b" }] };
      const req3: ChatRequest = { messages: [{ role: "user", content: "c" }] };

      expect(await provider.chat(req1)).toBe(first);
      expect((await provider.chat(req2)).text).toBe("echo:b");
      const events = await collect(provider.stream(req3));
      expect(events.at(-1)).toMatchObject({ type: "response", response: { text: "third" } });
      expect(seen).toEqual([req2]);
      expect(provider.requests).toEqual([req1, req2, req3]);
    });

    it("throws once the script is used up", async () => {
      const provider = createMockProvider({ script: [mockTextResponse("only")] });
      await provider.chat({ messages: [] });
      await expect(provider.chat({ messages: [] })).rejects.toThrow(/script exhausted/);
    });

    it("streams text deltas and tool calls in message order, ending with the response", async () => {
      const response = mockToolCallResponse(
        [
          { id: "c1", name: "read_file", input: { path: "src/a.ts" } },
          { id: "c2", name: "search_code", input: { query: "eval" } },
        ],
        { text: "Let me look at the files." },
      );
      const provider = createMockProvider({ script: [response] });

      const events = await collect(provider.stream({ messages: [{ role: "user", content: "go" }] }));

      expect(events.map((event) => event.type)).toEqual([
        ...Array<string>(6).fill("text_delta"), // "Let ", "me ", "look ", "at ", "the ", "files."
        "tool_call",
        "tool_call",
        "response",
      ]);
      const text = events.flatMap((event) => (event.type === "text_delta" ? [event.text] : [])).join("");
      expect(text).toBe("Let me look at the files.");
      expect(events.filter((event) => event.type === "tool_call").map((event) => event.call.id)).toEqual(["c1", "c2"]);
      expect(events.at(-1)).toEqual({ type: "response", response });
      expect(response.stopReason).toBe("tool_use");
      expect(response.toolCalls).toHaveLength(2);
    });

    it("honours an aborted signal", async () => {
      const provider = createMockProvider({ script: [mockTextResponse("x")] });
      const controller = new AbortController();
      controller.abort();
      await expect(provider.chat({ messages: [] }, { signal: controller.signal })).rejects.toThrow();
      await expect(collect(provider.stream({ messages: [] }, { signal: controller.signal }))).rejects.toThrow();
    });
  });

  describe("default heuristic mode", () => {
    it("returns a valid ReviewResult JSON that is byte-identical for the same input", async () => {
      const a = await createMockProvider().chat(fenced(VULNERABLE_JS, "javascript"));
      const b = await createMockProvider().chat(fenced(VULNERABLE_JS, "javascript"));
      const provider = createMockProvider();
      const c = await provider.chat(fenced(VULNERABLE_JS, "javascript"));
      const d = await provider.chat(fenced(VULNERABLE_JS, "javascript"));

      expect(a.text).toBe(b.text);
      expect(c).toEqual(d);
      expect(a).toEqual(c);
      expect(a.stopReason).toBe("end_turn");
      expect(a.model).toBe("mock-1");
      expect(a.toolCalls).toEqual([]);
      expect(a.message.content).toEqual([{ type: "text", text: a.text }]);
      expect(() => ReviewResultSchema.parse(JSON.parse(a.text))).not.toThrow();
    });

    it("computes usage deterministically from character counts", async () => {
      const req = fenced(VULNERABLE_JS, "javascript");
      const response = await createMockProvider().chat(req);
      expect(response.usage.outputTokens).toBe(estimateTokens(response.text));
      expect(response.usage.inputTokens).toBe(
        estimateTokens([req.system, req.messages[0].content].join("\n")),
      );
      expect(estimateTokens("abcde")).toBe(2);
    });

    it("derives findings from the fenced code with correct line numbers", async () => {
      const response = await createMockProvider().chat(fenced(VULNERABLE_JS, "javascript"));
      const result = ReviewResultSchema.parse(JSON.parse(response.text));
      const byLine = result.findings.map((finding) => [finding.line, finding.category, finding.severity]);

      expect(byLine).toEqual(
        expect.arrayContaining([
          [1, "best_practice", "info"], // var
          [3, "security", "critical"], // eval
          [4, "security", "critical"], // SQL concatenation
          [4, "performance", "info"], // SELECT *
          [5, "security", "critical"], // hardcoded key
          [6, "best_practice", "info"], // ==
          [7, "bug", "warning"], // empty catch
          [9, "best_practice", "info"], // console.log
          [9, "refactoring", "info"], // TODO
        ]),
      );
      // Ordered by line.
      const lines = result.findings.map((finding) => finding.line ?? 0);
      expect(lines).toEqual([...lines].sort((x, y) => x - y));
      expect(result.findings.every((finding) => finding.file === null)).toBe(true);
      // The hardcoded-secret finding never echoes the secret.
      const secretFinding = result.findings.find((finding) => finding.line === 5);
      expect(secretFinding?.fixedCode).toBeNull();
      expect(JSON.stringify(secretFinding)).not.toContain("sk-live-1234567890");
      expect(result.summary).toMatch(/^Simulated review/);
      expect(result.overallScore).toBe(1);
      expect(result.improvedCode).toContain("let total = 0;");
      expect(result.improvedCode).toContain("if (result === null) {");
    });

    it("gives every pattern a title of its own that is already in stored form", () => {
      const LONG_LINE = `const text = "${"x".repeat(120)}";`;
      const samples: [string, string][] = [
        ["javascript", "eval(input);"],
        ["go", 'q := "SELECT id FROM t WHERE id = " + id'],
        ["ruby", 'password = "hunter2hunter2"'],
        ["javascript", "el.innerHTML = html;"],
        ["go", "h := md5.New()"],
        ["java", "try { run(); } catch (Exception e) {}"],
        ["python", "except:"],
        ["typescript", "items.forEach(async (item) => save(item));"],
        ["go", "SELECT * FROM t"],
        ["javascript", "const copy = JSON.parse(JSON.stringify(value));"],
        ["javascript", "if (a == b) {"],
        ["javascript", "var a = 1;"],
        ["javascript", "console.log(a);"],
        ["python", "for i in range(len(items)):"],
        ["rust", "// TODO: handle this"],
        ["javascript", LONG_LINE],
      ];
      const titles = samples.map(([language, line]) => {
        const { findings } = buildMockReview(line, language);
        expect(findings, line).toHaveLength(1);
        const [{ title, issue }] = findings;
        expect(normaliseTitle(title), line).toBe(title);
        expect(issue, line).not.toContain(title);
        return title;
      });
      expect(new Set(titles).size).toBe(samples.length);
      expect(titles).toMatchInlineSnapshot(`
        [
          "eval() runs a string as code",
          "SQL is built from strings, which allows injection",
          "A credential is written in the source code",
          "HTML is written from a string and can run scripts",
          "Hash uses MD5 or SHA-1, which are broken",
          "Empty catch block hides every error",
          "Bare except also catches KeyboardInterrupt and SystemExit",
          "forEach does not wait for its async callback",
          "SELECT * reads every column of the table",
          "Copying through JSON loses Dates, Maps and undefined",
          "Loose equality converts types before it compares",
          "var ignores block scope and is hoisted",
          "Console output was not removed",
          "Loop goes through indexes instead of items",
          "Comment marks unfinished work",
          "Line is over 120 characters long",
        ]
      `);
    });

    it("applies language-specific rules only to their languages", () => {
      const python = buildMockReview("try:\n    run()\nexcept:\n    pass\nfor i in range(len(xs)):\n    print(xs[i] == 1)", "python");
      expect(python.findings.map((finding) => [finding.line, finding.category])).toEqual([
        [3, "bug"],
        [5, "best_practice"],
      ]);
      expect(python.findings[0].fixedCode).toBe("except Exception:");
      expect(python.improvedCode).toContain("except Exception:");

      // `var` and `==` are idiomatic outside JS/TS; unknown language gets only language-agnostic rules.
      expect(buildMockReview("var x = 1\nif x == 2 {}", "swift").findings).toEqual([]);
      expect(buildMockReview("var x = eval(y) == 1", undefined).findings).toEqual([]);
    });

    it("reports clean code with no findings and labels the result as simulated", async () => {
      const response = await createMockProvider().chat(
        fenced("export function add(a: number, b: number): number {\n  return a + b;\n}", "typescript"),
      );
      const result = ReviewResultSchema.parse(JSON.parse(response.text));
      expect(result.findings).toEqual([]);
      expect(result.overallScore).toBe(9);
      expect(result.improvedCode).toBeNull();
      expect(result.summary).toContain("not a real AI review");
    });

    it("reads the fence from the latest user message that has one (e.g. after a repair turn)", async () => {
      const first = fenced("eval(x);", "javascript");
      const withRepair: ChatRequest = {
        messages: [
          ...first.messages,
          { role: "assistant", content: [{ type: "text", text: "not json" }] },
          { role: "user", content: [{ type: "text", text: "Please fix the JSON." }] },
        ],
      };
      const a = JSON.parse((await createMockProvider().chat(first)).text);
      const b = JSON.parse((await createMockProvider().chat(withRepair)).text);
      expect(b).toEqual(a);
    });

    it("falls back to the last user message when there is no fence, and caps findings", async () => {
      const code = Array.from({ length: 50 }, () => "// TODO").join("\n");
      const response = await createMockProvider().chat({ messages: [{ role: "user", content: code }] });
      const result = ReviewResultSchema.parse(JSON.parse(response.text));
      expect(result.findings.length).toBe(3);
      expect(result.findings.map((finding) => finding.line)).toEqual([1, 2, 3]);
    });

    it("streams the heuristic review as text deltas followed by the response", async () => {
      const req = fenced(VULNERABLE_JS, "javascript");
      const events = await collect(createMockProvider().stream(req));
      const last = events.at(-1) as Extract<StreamEvent, { type: "response" }>;
      const chat: ChatResponse = await createMockProvider().chat(req);

      expect(last.type).toBe("response");
      expect(events.slice(0, -1).every((event) => event.type === "text_delta")).toBe(true);
      expect(events.flatMap((event) => (event.type === "text_delta" ? [event.text] : [])).join("")).toBe(chat.text);
      expect(last.response).toEqual(chat);
    });
  });
});

const VERIFY_JS = [
  "function run(input) {",
  "  // eval(input) was here",
  "  const result = eval(input);",
  "  if (result == null) return 0;",
  "}",
].join("\n");

/** A verifier request as agent/verify-protocol.ts builds it, for a finding in `path` at `line`. */
function verifierRequest(line: number, category: Finding["category"], path = "src/run.js", code = VERIFY_JS): ChatRequest {
  const finding: Finding = {
    category,
    severity: "warning",
    file: path,
    line,
    endLine: null,
    issue: "Problem on this line.",
    suggestion: "Fix it.",
    fixedCode: null,
  };
  return {
    system: buildVerifierSystemPrompt(),
    messages: [
      {
        role: "user",
        content: buildVerifierUserPrompt({ finding, excerpt: { path, ...numberedExcerpt(code, line, null) }, hunk: null }),
      },
    ],
    responseFormat: { name: FINDING_VERDICT_FORMAT, schema: FindingVerdictSchema },
  };
}

describe("default verifier mode", () => {
  it("answers finding_verdict requests with a simulated verdict from the real heuristic rules", async () => {
    const provider = createMockProvider();
    const verdict = async (req: ChatRequest) => FindingVerdictSchema.parse(JSON.parse((await provider.chat(req)).text));

    const kept = await verdict(verifierRequest(3, "security"));
    expect(kept.decision).toBe("kept");
    expect(kept.reason.startsWith(`${MOCK_VERDICT_PREFIX} line 3 matches a security pattern`)).toBe(true);
    // The same pattern only in a comment, a rule of an incompatible category, a rule for another language.
    expect((await verdict(verifierRequest(2, "security"))).decision).toBe("dropped");
    expect((await verdict(verifierRequest(3, "performance"))).decision).toBe("dropped");
    expect((await verdict(verifierRequest(4, "best_practice"))).decision).toBe("kept");
    expect((await verdict(verifierRequest(4, "best_practice", "src/run.py"))).decision).toBe("dropped");
    expect(provider.requests).toHaveLength(5);
  });

  it("works end to end through generateStructured", async () => {
    const result = await generateStructured({
      provider: createMockProvider(),
      schema: FindingVerdictSchema,
      name: FINDING_VERDICT_FORMAT,
      system: buildVerifierSystemPrompt(),
      messages: verifierRequest(3, "bug").messages,
      maxTokens: 1_024,
    });
    expect(result.attempts).toBe(1);
    expect(result.value.decision).toBe("kept");
    expect(result.model).toBe("mock-1");
  });

  it("dispatches on the format name only: without it the same prompt gets the snippet heuristic", async () => {
    const plain: ChatRequest = { ...verifierRequest(3, "security"), responseFormat: undefined };
    const response = await createMockProvider().chat(plain);
    expect(ReviewResultSchema.safeParse(JSON.parse(response.text)).success).toBe(true);
  });

  it("lets a script take precedence over the verifier", async () => {
    const provider = createMockProvider({ script: [mockTextResponse('{"decision":"dropped","reason":"Scripted."}')] });
    expect(JSON.parse((await provider.chat(verifierRequest(3, "security"))).text)).toEqual({
      decision: "dropped",
      reason: "Scripted.",
    });
  });
});

/** A prover request as sandbox/runSandboxProofs builds it. */
function proverRequest(): ChatRequest {
  const finding = {
    id: "f1",
    category: "security" as const,
    severity: "critical" as const,
    file: "src/run.js",
    line: 3,
    endLine: null,
    issue: "eval on input.",
    suggestion: "Do not eval.",
    fixedCode: null,
  };
  return {
    system: buildProverSystemPrompt("javascript"),
    messages: [
      {
        role: "user",
        content: buildProverUserPrompt({
          finding,
          files: [{ path: "src/run.js", content: VERIFY_JS }],
          language: "javascript",
        }),
      },
    ],
    maxTokens: 8_000,
    responseFormat: { name: SANDBOX_PLAN_FORMAT, schema: SandboxPlanSchema },
  };
}

describe("default prover mode", () => {
  it("declines every sandbox_plan request with the simulated reason", async () => {
    const provider = createMockProvider();
    const plan = SandboxPlanSchema.parse(JSON.parse((await provider.chat(proverRequest())).text));
    expect(plan).toEqual({
      testable: false,
      reason: MOCK_PROVER_DECLINE_REASON,
      testPath: null,
      testCode: null,
      edits: [],
    });
    expect(provider.requests).toHaveLength(1);
  });

  it("works end to end through generateStructured", async () => {
    const req = proverRequest();
    const result = await generateStructured({
      provider: createMockProvider(),
      schema: SandboxPlanSchema,
      name: SANDBOX_PLAN_FORMAT,
      system: req.system,
      messages: req.messages,
      maxTokens: 8_000,
    });
    expect(result.attempts).toBe(1);
    expect(result.value.testable).toBe(false);
    expect(result.value.reason).toBe(MOCK_PROVER_DECLINE_REASON);
  });

  it("dispatches on the format name only: without it the same prompt gets the snippet heuristic", async () => {
    const plain: ChatRequest = { ...proverRequest(), responseFormat: undefined };
    const response = await createMockProvider().chat(plain);
    expect(ReviewResultSchema.safeParse(JSON.parse(response.text)).success).toBe(true);
  });

  it("lets a script take precedence over the prover", async () => {
    const scripted = '{"testable":true,"reason":"Scripted.","testPath":"test/run.test.js","testCode":"x","edits":[]}';
    const provider = createMockProvider({ script: [mockTextResponse(scripted)] });
    expect((await provider.chat(proverRequest())).text).toBe(scripted);
  });
});

describe("mockRuleCategories", () => {
  it("returns the category of every rule for the language that matches the line", () => {
    expect(mockRuleCategories("if (eval(x) == y) {}", "javascript")).toEqual(["security", "best_practice"]);
    expect(mockRuleCategories("except:", "python")).toEqual(["bug"]);
    expect(mockRuleCategories("return 1;", "javascript")).toEqual([]);
  });

  it("applies only language-agnostic rules when the language is unknown, as buildMockReview does", () => {
    expect(mockRuleCategories("eval(x) == y", undefined)).toEqual([]);
    expect(mockRuleCategories("SELECT * FROM t", undefined)).toEqual(["performance"]);
  });
});
