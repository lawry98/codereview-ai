import { describe, expect, it } from "vitest";

import { InputError } from "../errors";
import {
  createRunEmitter,
  MAX_TOOL_RESULT_SUMMARY_CHARS,
  RunEventSchema,
  type RunEvent,
  type RunEventInput,
} from "../events";
import { createMockProvider } from "../llm/mock";
import { reviewCode } from "../review/review-code";
import { createRunRecorder, parseRecording, type RunRecording } from "./recording";
import {
  createRedactingSink,
  MIN_SECRET_LENGTH,
  REDACTED,
  redactSecrets,
  redactText,
  sanitizeRecording,
  SECRET_PATTERNS,
} from "./sanitize";

// Credential-shaped strings are assembled at runtime so the repository never contains a literal key.
const ANTHROPIC_KEY = "sk-" + "ant-" + "api03-" + "A1b2C3d4".repeat(5);
const OPENAI_KEY = "sk-" + "proj-" + "Z9y8X7w6".repeat(4);
const OPENAI_LEGACY_KEY = "sk-" + "Q".repeat(24);
const GITHUB_TOKEN = "gh" + "p_" + "a1B2c3D4e5".repeat(4);
const GITHUB_OAUTH = "gh" + "o_" + "z".repeat(36);
const GITHUB_PAT = "github" + "_pat_" + "11ABCDEFG_" + "x".repeat(40);
const AWS_KEY_ID = "AK" + "IA" + "IOSFODNN7EXAMPL0";
const SLACK_TOKEN = "xo" + "xb-" + "1234567890-abcdefghij";
const BEARER = "eyJhbGciOi" + "JIUzI1NiJ9.e30." + "c2lnbmF0dXJl".repeat(2);
const PEM_BODY = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASC" + "\n" + "BKcwggSjAgEAAoIBAQC7".repeat(2);
const pem = (kind: string) =>
  `-----BEGIN ${kind}PRIVATE KEY-----\n${PEM_BODY}\n-----END ${kind}PRIVATE KEY-----`;

/** A configured secret that matches no pattern: only exact-value redaction can catch it. */
const SERVER_SECRET = "correct-horse-battery-staple-42";

const T0 = Date.parse("2026-12-23T10:00:00.000Z");

function stamp(inputs: RunEventInput[], sink?: (event: RunEvent) => void): RunEvent[] {
  const events: RunEvent[] = [];
  let tick = 0;
  const emitter = createRunEmitter(
    "run_1",
    (event) => {
      events.push(event);
      sink?.(event);
    },
    { now: () => new Date(T0 + tick++ * 1000) },
  );
  for (const input of inputs) emitter.emit(input);
  return events;
}

/** A run that carries `secret` in a nested tool input, a finding, a tool result and the done summary. */
function leakyRun(secret: string): RunEventInput[] {
  return [
    { type: "step_started", stepId: "step-1", label: "Step 1", kind: "tool" },
    {
      type: "tool_call",
      stepId: "step-1",
      callId: "c1",
      name: "search_code",
      input: { query: "token", options: { headers: [`Authorization: token ${secret}`], depth: 2, exact: true } },
    },
    {
      type: "finding",
      finding: {
        id: "f1",
        category: "security",
        severity: "critical",
        file: "src/config.ts",
        line: 3,
        endLine: 3,
        issue: `Hard-coded credential ${secret} committed to the repository`,
        suggestion: "Load it from the environment",
        fixedCode: `const token = process.env.TOKEN; // was ${secret}`,
      },
    },
    { type: "tool_result", stepId: "step-1", callId: "c1", name: "search_code", ok: true, summary: `1 match: ${secret}` },
    {
      type: "done",
      summary: `Simulated review: found ${secret} in src/config.ts.`,
      overallScore: 3,
      findingCount: 1,
      usage: { inputTokens: 10, outputTokens: 5 },
      provider: "mock",
      model: "mock-1",
      simulated: true,
      durationMs: 5,
      stopReason: "finished",
      steps: 1,
    },
  ];
}

const errorRun = (secret: string): RunEventInput[] => [
  { type: "step_started", stepId: "source", label: "Loading", kind: "other" },
  { type: "error", code: "provider_auth", message: `Key ${secret} was rejected`, retryable: false },
];

function toRecording(events: RunEvent[], overrides: Partial<RunRecording> = {}): RunRecording {
  return {
    v: 1,
    id: "rec_1",
    createdAt: events[0].ts,
    expiresAt: null,
    target: { kind: "github_pr", owner: "octo", repo: "hello", number: 7 },
    label: "octo/hello#7",
    provider: "mock",
    model: "mock-1",
    simulated: true,
    events,
    ...overrides,
  };
}

describe("redactText", () => {
  it("redacts exact secret values", () => {
    expect(redactText(`a ${SERVER_SECRET} b ${SERVER_SECRET}`, [SERVER_SECRET])).toBe(`a ${REDACTED} b ${REDACTED}`);
  });

  it("trims secrets and ignores short, empty and missing ones", () => {
    expect(MIN_SECRET_LENGTH).toBe(8);
    expect(redactText(`x ${SERVER_SECRET} y`, [`  ${SERVER_SECRET}\n`])).toBe(`x ${REDACTED} y`);
    expect(redactText("pass1234 and abcdefg", ["abcdefg", " pass12 ", "", null, undefined])).toBe(
      "pass1234 and abcdefg",
    );
    expect(redactText("pass1234 and abcdefg", ["pass1234"])).toBe(`${REDACTED} and abcdefg`);
  });

  it("replaces the longest secret first", () => {
    const short = "abcdefgh";
    const long = `${short}-and-the-rest`;
    expect(redactText(`v=${long}; w=${short}`, [short, long])).toBe(`v=${REDACTED}; w=${REDACTED}`);
  });

  it.each([
    ["anthropic_api_key", ANTHROPIC_KEY],
    ["openai_api_key", OPENAI_KEY],
    ["openai_api_key", OPENAI_LEGACY_KEY],
    ["github_token", GITHUB_TOKEN],
    ["github_token", GITHUB_OAUTH],
    ["github_fine_grained_pat", GITHUB_PAT],
    ["aws_access_key_id", AWS_KEY_ID],
    ["slack_token", SLACK_TOKEN],
  ])("redacts %s patterns without knowing the value", (name, key) => {
    const pattern = SECRET_PATTERNS.find((p) => p.name === name);
    expect(pattern, name).toBeDefined();
    const text = `const key = "${key}";`;
    expect(text.replace(pattern!.regex, REDACTED)).toBe(`const key = "${REDACTED}";`);
    expect(redactText(text, [])).toBe(`const key = "${REDACTED}";`);
  });

  it("redacts bearer tokens and keeps the scheme readable", () => {
    expect(redactText(`Authorization: Bearer ${BEARER}`, [])).toBe(`Authorization: Bearer ${REDACTED}`);
    expect(redactText(`headers: { auth: "bearer  ${BEARER}" }`, [])).toBe(`headers: { auth: "bearer  ${REDACTED}" }`);
    expect(redactText("Bearer short", [])).toBe("Bearer short");
  });

  it("redacts PEM private-key blocks, including truncated ones", () => {
    for (const kind of ["", "RSA ", "EC ", "OPENSSH ", "ENCRYPTED "]) {
      expect(redactText(`key:\n${pem(kind)}\nafter`, [])).toBe(`key:\n${REDACTED}\nafter`);
    }
    const truncated = `-----BEGIN RSA PRIVATE KEY-----\n${PEM_BODY}\u2026 (truncated)`;
    const redacted = redactText(`x ${truncated}`, []);
    expect(redacted).toBe(`x ${REDACTED}\u2026 (truncated)`);
    expect(redacted).not.toContain("MIIEvQ");
    expect(redactText("-----BEGIN PUBLIC KEY-----\nMIIB\n-----END PUBLIC KEY-----", [])).toContain("MIIB");
  });

  it("covers every documented pattern family", () => {
    expect(SECRET_PATTERNS.map((p) => p.name)).toEqual([
      "anthropic_api_key",
      "openai_api_key",
      "github_token",
      "github_fine_grained_pat",
      "aws_access_key_id",
      "slack_token",
      "bearer_token",
      "private_key_block",
    ]);
    expect(SECRET_PATTERNS.every((p) => p.regex.global)).toBe(true);
  });

  it("leaves ordinary code and identifiers alone", () => {
    const code = [
      "const riskAssessment = 'risk-assessment-component-wrapper';",
      "task-scheduler-background-worker-pool",
      "function sk() { return 'sk-short'; }",
      "highp_vector_component_precision_x",
    ].join("\n");
    expect(redactText(code, [])).toBe(code);
  });

  it("is stable when applied repeatedly (global regexes keep no state)", () => {
    const text = `${ANTHROPIC_KEY} ${GITHUB_TOKEN}`;
    expect(redactText(text, [])).toBe(`${REDACTED} ${REDACTED}`);
    expect(redactText(text, [])).toBe(`${REDACTED} ${REDACTED}`);
  });
});

describe("redactSecrets", () => {
  it("deep-copies and redacts every string value without touching keys or non-strings", () => {
    const input = {
      [SERVER_SECRET]: "key stays",
      nested: { list: [SERVER_SECRET, 42, true, null, { deep: `x${SERVER_SECRET}y` }] },
      count: 3,
      missing: undefined,
    };
    const before = structuredClone(input);

    const output = redactSecrets(input, [SERVER_SECRET]);

    expect(output).toEqual({
      [SERVER_SECRET]: "key stays",
      nested: { list: [REDACTED, 42, true, null, { deep: `x${REDACTED}y` }] },
      count: 3,
      missing: undefined,
    });
    expect(input).toEqual(before);
    expect(output).not.toBe(input);
    expect(output.nested).not.toBe(input.nested);
    expect(output.nested.list).not.toBe(input.nested.list);
  });

  it("redacts top-level strings and keeps a __proto__ key as data", () => {
    expect(redactSecrets(`token ${SERVER_SECRET}`, [SERVER_SECRET])).toBe(`token ${REDACTED}`);
    expect(redactSecrets(7, [SERVER_SECRET])).toBe(7);

    const parsed = JSON.parse(`{"__proto__": {"polluted": "${SERVER_SECRET}"}}`) as Record<string, unknown>;
    const output = redactSecrets(parsed, [SERVER_SECRET]);
    expect(Object.getPrototypeOf(output)).toBe(Object.prototype);
    expect(Object.keys(output)).toEqual(["__proto__"]);
    expect(JSON.stringify(output)).toBe(`{"__proto__":{"polluted":"${REDACTED}"}}`);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("handles cyclic values", () => {
    const cyclic: Record<string, unknown> = { secret: SERVER_SECRET };
    cyclic.self = cyclic;
    const output = redactSecrets(cyclic, [SERVER_SECRET]);
    expect(output.secret).toBe(REDACTED);
    expect(output.self).toBe(output);
  });

  it("redacts exact values inside tool_call input, a finding, a tool result and the done summary", () => {
    const events = stamp(leakyRun(SERVER_SECRET));
    const redacted = redactSecrets(events, [SERVER_SECRET]);

    expect(JSON.stringify(events)).toContain(SERVER_SECRET);
    expect(JSON.stringify(redacted)).not.toContain(SERVER_SECRET);
    expect(redacted[1]).toMatchObject({
      input: { query: "token", options: { headers: [`Authorization: token ${REDACTED}`], depth: 2, exact: true } },
    });
    expect(redacted[2]).toMatchObject({
      finding: { issue: `Hard-coded credential ${REDACTED} committed to the repository` },
    });
    expect(redacted[4]).toMatchObject({ summary: `Simulated review: found ${REDACTED} in src/config.ts.` });
    expect(redacted.map((event) => RunEventSchema.safeParse(event).success)).toEqual(events.map(() => true));
  });

  it("redacts an error message", () => {
    const [, error] = redactSecrets(stamp(errorRun(SERVER_SECRET)), [SERVER_SECRET]);
    expect(error).toMatchObject({ type: "error", message: `Key ${REDACTED} was rejected` });
  });
});

describe("createRedactingSink", () => {
  it("forwards redacted events that still validate", () => {
    const forwarded: RunEvent[] = [];
    const sink = createRedactingSink((event) => forwarded.push(event), [SERVER_SECRET]);

    const original = stamp([...leakyRun(SERVER_SECRET)], sink);

    expect(forwarded).toHaveLength(original.length);
    expect(JSON.stringify(forwarded)).not.toContain(SERVER_SECRET);
    for (const event of forwarded) expect(RunEventSchema.parse(event)).toEqual(event);
    expect(forwarded.map((event) => event.seq)).toEqual(original.map((event) => event.seq));
    expect(JSON.stringify(original)).toContain(SERVER_SECRET);
  });

  it("keeps a tool result summary within its cap when redaction makes it longer", () => {
    const forwarded: RunEvent[] = [];
    const secret = "pw-12345";
    const summary = `${"x".repeat(MAX_TOOL_RESULT_SUMMARY_CHARS - secret.length)}${secret}`;
    expect(summary).toHaveLength(MAX_TOOL_RESULT_SUMMARY_CHARS);
    const sink = createRedactingSink((event) => forwarded.push(event), [secret]);

    stamp([{ type: "tool_result", stepId: "s", callId: "c", name: "read_file", ok: true, summary }], sink);

    expect(forwarded).toHaveLength(1);
    const [event] = forwarded;
    expect(event.type === "tool_result" && event.summary.length).toBe(MAX_TOOL_RESULT_SUMMARY_CHARS);
    expect(JSON.stringify(event)).not.toContain(secret);
  });

  it("drops an event that redaction made invalid instead of forwarding it", () => {
    const forwarded: RunEvent[] = [];
    const [event] = stamp([{ type: "step_started", stepId: "s", label: "x", kind: "tool" }]);
    createRedactingSink((e) => forwarded.push(e), [event.ts])(event);
    expect(forwarded).toEqual([]);
  });

  it("redacts a real Mock run streamed through it", async () => {
    const forwarded: RunEvent[] = [];
    const raw: RunEvent[] = [];
    const provider = createMockProvider();
    const redacting = createRedactingSink((event) => forwarded.push(event), [ANTHROPIC_KEY]);

    await reviewCode(
      { code: `const apiKey = "${ANTHROPIC_KEY}";\nfetch(url, { headers: { "x-api-key": apiKey } });\n`, language: "typescript" },
      {
        provider,
        emit: (event) => {
          raw.push(event);
          redacting(event);
        },
      },
    );

    expect(forwarded).toHaveLength(raw.length);
    expect(forwarded.at(-1)).toMatchObject({ type: "done", simulated: true });
    expect(JSON.stringify(forwarded)).not.toContain(ANTHROPIC_KEY);
    for (const event of forwarded) expect(RunEventSchema.safeParse(event).success).toBe(true);
  });
});

describe("sanitizeRecording", () => {
  it("returns a redacted, valid copy and leaves the input untouched", () => {
    const recording = toRecording(stamp(leakyRun(SERVER_SECRET)), { label: `octo/hello#7 ${GITHUB_TOKEN}` });
    const before = structuredClone(recording);

    const sanitized = sanitizeRecording(recording, { secrets: [SERVER_SECRET] });

    expect(recording).toEqual(before);
    expect(parseRecording(sanitized)).toEqual(sanitized);
    const json = JSON.stringify(sanitized);
    expect(json).not.toContain(SERVER_SECRET);
    expect(json).not.toContain(GITHUB_TOKEN);
    expect(sanitized).toMatchObject({
      id: "rec_1",
      createdAt: recording.createdAt,
      target: recording.target,
      label: `octo/hello#7 ${REDACTED}`,
      provider: "mock",
      model: "mock-1",
      simulated: true,
    });
    expect(sanitized.events).toHaveLength(recording.events.length);
  });

  it("sanitizes a run that ended with an error", () => {
    const recording = toRecording(stamp(errorRun(OPENAI_KEY)));
    const sanitized = sanitizeRecording(recording, { secrets: [] });
    expect(sanitized.events.at(-1)).toMatchObject({ message: `Key ${REDACTED} was rejected` });
  });

  it("keeps the label within its cap", () => {
    const secret = "pw-12345";
    const recording = toRecording(stamp(leakyRun("nothing-secret")), { label: `${"l".repeat(192)}${secret}` });
    const sanitized = sanitizeRecording(recording, { secrets: [secret] });
    expect(sanitized.label).toHaveLength(200);
    expect(sanitized.label).not.toContain(secret);
  });

  it("sanitizes what a recorder captured from a real Mock run", async () => {
    const provider = createMockProvider();
    const recorder = createRunRecorder();
    await reviewCode(
      { code: `token = "${GITHUB_TOKEN}"\nprint(token)\n`, language: "python" },
      { provider, emit: recorder.sink, runId: "rec_mock" },
    );
    const recording = recorder.toRecording({
      id: "rec_mock",
      target: null,
      label: "Python snippet",
      provider: provider.id,
      model: provider.model,
      simulated: provider.simulated,
    });

    const sanitized = sanitizeRecording(recording, { secrets: [SERVER_SECRET] });
    expect(parseRecording(sanitized)).toEqual(sanitized);
    expect(JSON.stringify(sanitized)).not.toContain(GITHUB_TOKEN);
  });

  it("throws InputError when redaction would leave an invalid recording", () => {
    const recording = toRecording(stamp(leakyRun("nothing-secret")));
    expect(() => sanitizeRecording(recording, { secrets: [recording.events[1].ts] })).toThrow(InputError);
  });
});
