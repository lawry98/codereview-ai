import { describe, expect, it } from "vitest";

import { MAX_TOOL_INPUT_STRING_CHARS, summariseToolInput } from "../agent/tools";
import { InputError } from "../errors";
import {
  createRunEmitter,
  MAX_SANDBOX_OUTPUT_CHARS,
  MAX_SANDBOX_TEST_CODE_CHARS,
  MAX_TOOL_RESULT_SUMMARY_CHARS,
  MAX_VERDICT_REASON_CHARS,
  RunEventSchema,
  truncateText,
  type RunEvent,
  type RunEventInput,
} from "../events";
import { createMockProvider } from "../llm/mock";
import { reviewCode } from "../review/review-code";
import type { ReviewedSource } from "../source/reviewed";
import { createRunRecorder, parseRecording, type RunRecording } from "./recording";
import {
  createRedactingSink,
  MIN_CUT_PREFIX_LENGTH,
  MIN_CUT_SECRET_LENGTH,
  MIN_SECRET_LENGTH,
  REDACTED,
  redactSecrets,
  redactText,
  sanitizeRecording,
  SECRET_PATTERNS,
  TRUNCATION_MARKER,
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

  it("stays fast on long runs of blanks", () => {
    const text = `Bearer${" ".repeat(20_000)}\n`.repeat(13);
    const started = performance.now();
    expect(redactText(text, [])).toBe(text);
    expect(performance.now() - started).toBeLessThan(1000);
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

// ---------------------------------------------------------------------------------------------------------------
// Secrets cut by core's truncation (P4-FIX-01): core caps event texts before the route's redaction runs, so only the
// start of a key can be left in an event.
// ---------------------------------------------------------------------------------------------------------------

/** A visitor key that matches no `SECRET_PATTERNS` entry: only the exact-value layers can catch it. */
const CUT_KEY = ["visitor", "key", "Qw7Er9Ty3Ui5Op1As", "Zx2Cv4Bn6"].join("_");

/** A second one, made of words. */
const OTHER_CUT_KEY = "correct-horse-battery-staple-43";

/** Readable text in front of a secret, `length` characters long. */
const lead = (length: number) => "Checked the cited lines and the config. ".repeat(120).slice(0, length);

/** `secret` behind text, cut by core's `truncateText` at `cap` so that exactly its first `kept` characters survive. */
const cutBehind = (secret: string, kept: number, cap: number) =>
  truncateText(`${lead(cap - 1 - kept)}${secret} and the rest of the text`, cap);

describe("redactText with secrets cut by truncation", () => {
  const cutSecrets = [OTHER_CUT_KEY, CUT_KEY, ANTHROPIC_KEY];

  it("uses core's truncation marker and documented thresholds", () => {
    expect(TRUNCATION_MARKER).toBe("\u2026");
    expect(truncateText("abcdef", 4)).toBe(`abc${TRUNCATION_MARKER}`);
    expect(MIN_CUT_SECRET_LENGTH).toBe(12);
    expect(MIN_CUT_PREFIX_LENGTH).toBe(8);
  });

  const boundaries = (secret: string) =>
    [8, 9, 10, 12, 16, 22, secret.length - 1, secret.length].map((kept) => [secret.slice(0, 6), kept, secret] as const);

  it.each([...boundaries(OTHER_CUT_KEY), ...boundaries(CUT_KEY), ...boundaries(ANTHROPIC_KEY)])(
    "redacts the start of %s... left by a cut after %i characters, with the marker",
    (_name, kept, secret) => {
      const text = cutBehind(secret, kept, 120);
      expect(text).toBe(`${lead(119 - kept)}${secret.slice(0, kept)}${TRUNCATION_MARKER}`);
      const redacted = redactText(text, [], { cutSecrets });
      expect(redacted).toBe(`${lead(119 - kept)}${REDACTED}${TRUNCATION_MARKER}`);
      expect(redacted).not.toContain(secret.slice(0, MIN_CUT_PREFIX_LENGTH));
    },
  );

  it.each([...boundaries(OTHER_CUT_KEY), ...boundaries(CUT_KEY), ...boundaries(ANTHROPIC_KEY)])(
    "redacts the start of %s... left by a cut after %i characters, without a marker",
    (_name, kept, secret) => {
      // A raw cut, as the sandbox adapters make at their byte caps.
      const text = `${lead(40)}${secret}`.slice(0, 40 + kept);
      const redacted = redactText(text, [], { cutSecrets });
      expect(redacted).toBe(`${lead(40)}${REDACTED}`);
      expect(redacted).not.toContain(secret.slice(0, MIN_CUT_PREFIX_LENGTH));
    },
  );

  it("leaves overlaps shorter than the minimum start alone", () => {
    for (const kept of [1, 4, MIN_CUT_PREFIX_LENGTH - 1]) {
      for (const secret of cutSecrets) {
        const marked = cutBehind(secret, kept, 80);
        expect(redactText(marked, [], { cutSecrets }), `${kept} + marker`).toBe(marked);
        const raw = `${lead(40)}${secret.slice(0, kept)}`;
        expect(redactText(raw, [], { cutSecrets }), `${kept} raw`).toBe(raw);
      }
    }
  });

  it("only redacts cut starts of secrets of at least the minimum length", () => {
    const below = "tiny-secret"; // 11 characters: exact redaction only
    expect(below.length).toBe(MIN_CUT_SECRET_LENGTH - 1);
    expect(redactText(`a ${below.slice(0, 10)}${TRUNCATION_MARKER}`, [], { cutSecrets: [below] })).toBe(
      `a ${below.slice(0, 10)}${TRUNCATION_MARKER}`,
    );
    expect(redactText(`a ${below.slice(0, 9)}`, [], { cutSecrets: [below] })).toBe(`a ${below.slice(0, 9)}`);
    expect(redactText(`a ${below} b`, [], { cutSecrets: [below] })).toBe(`a ${REDACTED} b`);

    const atLimit = "short-secret"; // 12 characters
    expect(atLimit.length).toBe(MIN_CUT_SECRET_LENGTH);
    expect(redactText(`a ${atLimit.slice(0, 8)}${TRUNCATION_MARKER}`, [], { cutSecrets: [atLimit] })).toBe(
      `a ${REDACTED}${TRUNCATION_MARKER}`,
    );
    expect(redactText(`a ${atLimit.slice(0, 7)}${TRUNCATION_MARKER}`, [], { cutSecrets: [atLimit] })).toBe(
      `a ${atLimit.slice(0, 7)}${TRUNCATION_MARKER}`,
    );
  });

  it("leaves the start of a secret alone where no cut follows it", () => {
    const start = OTHER_CUT_KEY.slice(0, 13); // "correct-horse"
    expect(redactText(`${start} is a well-known phrase`, [], { cutSecrets })).toBe(`${start} is a well-known phrase`);
    expect(redactText(`${start}${TRUNCATION_MARKER}x`, [], { cutSecrets })).toBe(`${REDACTED}${TRUNCATION_MARKER}x`);
  });

  it("redacts cut starts inside a cut JSON preview and keeps every marker", () => {
    const text =
      `{"query":"token ${OTHER_CUT_KEY.slice(0, 17)}${TRUNCATION_MARKER}","path":"src/${TRUNCATION_MARKER}",` +
      `"note":"${CUT_KEY.slice(0, 9)}${TRUNCATION_MARKER}${TRUNCATION_MARKER}","more":"${CUT_KEY.slice(0, 12)}`;
    expect(redactText(text, [], { cutSecrets })).toBe(
      `{"query":"token ${REDACTED}${TRUNCATION_MARKER}","path":"src/${TRUNCATION_MARKER}",` +
        `"note":"${REDACTED}${TRUNCATION_MARKER}${TRUNCATION_MARKER}","more":"${REDACTED}`,
    );
  });

  it("redacts the longest cut start whole, even when a shorter secret lies inside it", () => {
    const long = "alpha-bravo-charlie-delta-echo";
    const inside = "bravo-charlie";
    expect(redactText(`see ${long.slice(0, 22)}${TRUNCATION_MARKER}`, [], { cutSecrets: [inside, long] })).toBe(
      `see ${REDACTED}${TRUNCATION_MARKER}`,
    );
    const release = "release-token-0123456789abcdef";
    const token = "token-0123456789abcdef";
    expect(redactText(`v=${release.slice(0, 19)}${TRUNCATION_MARKER}`, [], { cutSecrets: [token, release] })).toBe(
      `v=${REDACTED}${TRUNCATION_MARKER}`,
    );
  });

  it("still redacts whole secrets and patterns elsewhere in the text, and is stable", () => {
    const text = `key ${OTHER_CUT_KEY}, ${GITHUB_TOKEN} then ${CUT_KEY.slice(0, 12)}${TRUNCATION_MARKER}`;
    const redacted = redactText(text, [], { cutSecrets: [`  ${CUT_KEY}\n`, OTHER_CUT_KEY] });
    expect(redacted).toBe(`key ${REDACTED}, ${REDACTED} then ${REDACTED}${TRUNCATION_MARKER}`);
    expect(redactText(redacted, [], { cutSecrets: [CUT_KEY, OTHER_CUT_KEY] })).toBe(redacted);
    expect(redactText(text, [], { cutSecrets: [CUT_KEY, OTHER_CUT_KEY] })).toBe(redacted);
  });

  it("applies to every string redactSecrets walks", () => {
    const value = {
      list: [`a ${CUT_KEY.slice(0, 10)}${TRUNCATION_MARKER}`, `b ${CUT_KEY.slice(0, 7)}${TRUNCATION_MARKER}`],
      nested: { text: `c ${OTHER_CUT_KEY.slice(0, 20)}` },
      [CUT_KEY.slice(0, 12)]: 1,
    };
    expect(redactSecrets(value, [], { cutSecrets: [CUT_KEY, OTHER_CUT_KEY] })).toEqual({
      list: [`a ${REDACTED}${TRUNCATION_MARKER}`, `b ${CUT_KEY.slice(0, 7)}${TRUNCATION_MARKER}`],
      nested: { text: `c ${REDACTED}` },
      [CUT_KEY.slice(0, 12)]: 1, // keys are kept, as before
    });
  });
});

describe("secrets cut by core truncation, through the sink and the sanitizer", () => {
  /** A run in which every text core caps holds `secret`, cut so that only its first `kept` characters survive. */
  function cutRun(secret: string, kept: number): RunEventInput[] {
    const behind = (cap: number) => `${lead(cap - 1 - kept)}${secret} and the rest of the text`;
    const many = Array.from({ length: 60 }, (_, index) => `${lead(31 - kept)}${secret} ${index}`);
    return [
      { type: "step_started", stepId: "s1", label: "Step 1", kind: "tool" },
      {
        type: "tool_call",
        stepId: "s1",
        callId: "c1",
        name: "finish",
        input: summariseToolInput("finish", { summary: behind(MAX_TOOL_INPUT_STRING_CHARS), overallScore: 4 }),
      },
      // Too large for a structured copy: the event carries a cut string of the compact JSON instead.
      { type: "tool_call", stepId: "s1", callId: "c2", name: "search_code", input: summariseToolInput("x", { many }) },
      {
        type: "tool_result",
        stepId: "s1",
        callId: "c1",
        name: "finish",
        ok: true,
        summary: truncateText(behind(MAX_TOOL_RESULT_SUMMARY_CHARS), MAX_TOOL_RESULT_SUMMARY_CHARS),
      },
      {
        type: "verdict",
        findingId: "f1",
        decision: "dropped",
        reason: truncateText(behind(MAX_VERDICT_REASON_CHARS), MAX_VERDICT_REASON_CHARS),
        stage: "verify",
      },
      {
        type: "sandbox_result",
        findingId: "f1",
        phase: "repro",
        passed: false,
        exitCode: 1,
        output: truncateText(behind(MAX_SANDBOX_OUTPUT_CHARS), MAX_SANDBOX_OUTPUT_CHARS),
        durationMs: 3,
        language: "typescript",
        testCode: truncateText(behind(MAX_SANDBOX_TEST_CODE_CHARS), MAX_SANDBOX_TEST_CODE_CHARS),
      },
      // A raw cut without a marker.
      { type: "error", code: "provider_auth", message: `${lead(30)}${secret}`.slice(0, 30 + kept), retryable: false },
    ];
  }

  const CUT = { cutSecrets: [CUT_KEY] };
  const KEPT = [8, 9, 10, 15, 22, CUT_KEY.length - 1];

  it.each(KEPT)("never forwards %i surviving key characters from a BYOK stream", (kept) => {
    const forwarded: RunEvent[] = [];
    const original = stamp(cutRun(CUT_KEY, kept), createRedactingSink((event) => forwarded.push(event), [], CUT));

    // Core's caps cut the key in every event above; the raw events still carry its start.
    expect(JSON.stringify(original)).toContain(CUT_KEY.slice(0, kept));
    expect(JSON.stringify(original)).not.toContain(CUT_KEY);

    // Nothing was dropped, every event is valid and within its caps, and no 8-character start survived.
    expect(forwarded.map((event) => event.seq)).toEqual(original.map((event) => event.seq));
    for (const event of forwarded) expect(RunEventSchema.parse(event)).toEqual(event);
    expect(JSON.stringify(forwarded)).not.toContain(CUT_KEY.slice(0, MIN_CUT_PREFIX_LENGTH));

    // The marker stays whole: the characters before it make room when `[REDACTED]` is longer than the cut start.
    const verdict = forwarded.find((event) => event.type === "verdict");
    const cap = MAX_VERDICT_REASON_CHARS;
    expect(verdict?.type === "verdict" && verdict.reason).toHaveLength(Math.min(cap, cap - kept + REDACTED.length));
    expect(verdict?.type === "verdict" && verdict.reason.endsWith(`${REDACTED}${TRUNCATION_MARKER}`)).toBe(true);
    const proof = forwarded.find((event) => event.type === "sandbox_result");
    expect(proof?.type === "sandbox_result" && proof.output.endsWith(`${REDACTED}${TRUNCATION_MARKER}`)).toBe(true);
    expect(proof?.type === "sandbox_result" && proof.testCode?.endsWith(`${REDACTED}${TRUNCATION_MARKER}`)).toBe(true);
    const finish = forwarded.find((event) => event.type === "tool_call" && event.name === "finish");
    expect(finish).toMatchObject({ input: { summary: expect.stringMatching(/\[REDACTED\]\u2026$/) } });
  });

  it.each(KEPT)("never saves %i surviving key characters in a sanitized run", (kept) => {
    const events = stamp(cutRun(CUT_KEY, kept));
    const sanitized = sanitizeRecording(toRecording(events), { secrets: [SERVER_SECRET], ...CUT });

    expect(sanitized.events).toHaveLength(events.length);
    expect(parseRecording(sanitized)).toEqual(sanitized);
    expect(JSON.stringify(sanitized)).not.toContain(CUT_KEY.slice(0, MIN_CUT_PREFIX_LENGTH));
    const forwarded: RunEvent[] = [];
    for (const event of events) createRedactingSink((e) => forwarded.push(e), [], CUT)(event);
    expect(sanitized.events).toEqual(forwarded);
  });

  it("re-caps a redacted field by cutting its end when no trailing [REDACTED] can make room", () => {
    const forwarded: RunEvent[] = [];
    const secret = "pw-12345";
    const reason = `${secret}${"r".repeat(MAX_VERDICT_REASON_CHARS - secret.length)}`;
    stamp(
      [{ type: "verdict", findingId: "f1", decision: "kept", reason }],
      createRedactingSink((event) => forwarded.push(event), [secret]),
    );
    expect(forwarded).toHaveLength(1);
    const [event] = forwarded;
    expect(event.type === "verdict" && event.reason).toBe(
      truncateText(`${REDACTED}${reason.slice(secret.length)}`, MAX_VERDICT_REASON_CHARS),
    );
  });
});

describe("redaction and guesses of a configured secret", () => {
  const SECRETS = [SERVER_SECRET, ANTHROPIC_KEY, GITHUB_TOKEN, GITHUB_PAT];

  it("treats every start of a secret like any other text, wherever it stands", () => {
    for (const secret of SECRETS) {
      for (let length = MIN_CUT_PREFIX_LENGTH; length < secret.length; length += 1) {
        const start = secret.slice(0, length);
        const other = `${start.slice(0, -1)}${start.endsWith("0") ? "1" : "0"}`;
        for (const [before, after] of [["", ""], ["x", ""], ["", TRUNCATION_MARKER], ["x", TRUNCATION_MARKER]]) {
          const kind = (text: string) =>
            redactText(`${before}${text}${after}`, SECRETS).replace(text, "<text>");
          expect(kind(start), `${before}${start}${after}`).toBe(kind(other));
        }
      }
    }
  });

  it("still redacts the whole secret, behind a letter and at a cut", () => {
    for (const secret of SECRETS) {
      expect(redactText(`x${secret}${TRUNCATION_MARKER}`, SECRETS)).toBe(`x${REDACTED}${TRUNCATION_MARKER}`);
    }
  });
});

describe("names (labels, refs, paths) and finding titles", () => {
  const finding = (overrides: { file?: string; title?: string }): RunEventInput => ({
    type: "finding",
    finding: {
      id: "f1",
      category: "bug",
      severity: "warning",
      file: "src/a.ts",
      line: 1,
      endLine: null,
      issue: "Wrong",
      suggestion: "Right",
      fixedCode: null,
      ...overrides,
    },
  });
  /** A run whose names all end with `text`. */
  const namedRun = (text: string, title = text) =>
    toRecording(
      stamp([
        { type: "step_started", stepId: "source", label: `Fetching o/r@${text}`, kind: "tool" },
        finding({ file: `src/${text}`, title }),
        ...errorRun("no-secret").slice(1),
      ]),
      { target: { kind: "github_repo", owner: "o", repo: "r", ref: text }, label: `o/r@${text}` },
    );

  it("never tell whether they hold the start of a server secret: such a run is saved as it is", () => {
    for (const secret of [SERVER_SECRET, `${ANTHROPIC_KEY.slice(0, 13)}Q-w-E-r-T-y`]) {
      for (let length = MIN_CUT_PREFIX_LENGTH; length < 19; length += 1) {
        for (const start of [secret.slice(0, length), `x${secret.slice(0, length)}`]) {
          const run = namedRun(start);
          expect(sanitizeRecording(run, { secrets: [secret] }), start).toEqual(run);
          // A wrong guess gives the same answer.
          const wrong = namedRun(`${start.slice(0, -1)}_`);
          expect(sanitizeRecording(wrong, { secrets: [secret] })).toEqual(wrong);
        }
      }
    }
  });

  it("names do not use cutSecrets either, only the texts of the events do", () => {
    const run = namedRun(CUT_KEY.slice(0, 12), "A title");
    expect(sanitizeRecording(run, { secrets: [], cutSecrets: [CUT_KEY] })).toEqual(run);
    const forwarded: RunEvent[] = [];
    run.events.forEach(createRedactingSink((event) => forwarded.push(event), [], { cutSecrets: [CUT_KEY] }));
    expect(forwarded).toEqual(run.events);
  });

  it("a finding title loses the start of the visitor's own key that a cut left, but not of a server secret", () => {
    // What is left of a longer key in a title: it is cut at 80 characters before it gets here.
    for (const start of [CUT_KEY.slice(0, 12), `${CUT_KEY.slice(0, 12)}\u2026`]) {
      const run = namedRun("main", `Key ${start}`);
      const title = `Key ${start.replace(CUT_KEY.slice(0, 12), REDACTED)}`;
      const sanitized = sanitizeRecording(run, { secrets: [], cutSecrets: [CUT_KEY] });
      expect(sanitized.events[1]).toMatchObject({ finding: { title } });
      const forwarded: RunEvent[] = [];
      run.events.forEach(createRedactingSink((event) => forwarded.push(event), [], { cutSecrets: [CUT_KEY] }));
      expect(forwarded[1]).toMatchObject({ finding: { title } });
      expect(sanitizeRecording(run, { secrets: [CUT_KEY] })).toEqual(run);
    }
  });

  it("are redacted when they hold a whole secret", () => {
    const run = { ...namedRun("main"), label: `o/r ${CUT_KEY}` };
    const [step, reported] = stamp([
      { type: "step_started", stepId: "source", label: `Fetching ${CUT_KEY}`, kind: "tool" },
      finding({ file: `src/${CUT_KEY}.ts`, title: `Key ${CUT_KEY} is logged` }),
    ]);
    const events = [step, reported, ...run.events.slice(2)];
    for (const options of [{ secrets: [CUT_KEY] }, { secrets: [], cutSecrets: [CUT_KEY] }]) {
      const sanitized = sanitizeRecording({ ...run, events }, options);
      expect(JSON.stringify(sanitized)).not.toContain(CUT_KEY);
      expect(sanitized.label).toBe(`o/r ${REDACTED}`);
      expect(sanitized.events[1]).toMatchObject({
        finding: { file: `src/${REDACTED}.ts`, title: `Key ${REDACTED} is logged` },
      });
    }
  });

  it("keeps a title within its cap when redaction makes it longer, instead of dropping the finding", () => {
    const short = "pw-12345";
    const title = `${"t".repeat(80 - short.length)}${short}`;
    const run = { ...namedRun("main"), events: stamp([finding({ title }), ...errorRun("x").slice(1)]) };
    const sanitized = sanitizeRecording(run, { secrets: [short] });
    expect(sanitized.events[0]).toMatchObject({ finding: { title: `${"t".repeat(70)}${REDACTED}` } });
    const forwarded: RunEvent[] = [];
    run.events.forEach(createRedactingSink((event) => forwarded.push(event), [short]));
    expect(forwarded).toEqual(sanitized.events);
  });

  it("gives a finding without a title none", () => {
    const run = { ...namedRun("main"), events: stamp([finding({}), ...errorRun("x").slice(1)]) };
    expect(JSON.stringify(sanitizeRecording(run, { secrets: [] }))).toBe(JSON.stringify(run));
  });
});

describe("the reviewed source of a recording", () => {
  it("keeps every line of its patches in place", () => {
    const patch = ["@@ -1,1 +1,6 @@", ...pem("").split("\n").map((line) => `+${line}`), "+const after = 1;", " end"].join("\n");
    const source: ReviewedSource = {
      headSha: "3f2a9c41d0b7e6583a1c4d9e2f70b8865d1ac394",
      title: `Add ${GITHUB_TOKEN}`,
      files: [
        {
          path: `src/${SERVER_SECRET}.ts`,
          previousPath: null,
          status: "added",
          additions: 6,
          deletions: 0,
          patch,
          omitted: null,
          truncated: false,
        },
      ],
      moreFiles: false,
    };
    const sanitized = sanitizeRecording(toRecording(stamp(errorRun("x")), { source }), { secrets: [SERVER_SECRET] });
    const lines = sanitized.source?.files[0].patch?.split("\n") ?? [];
    expect(lines).toHaveLength(patch.split("\n").length);
    expect(lines.slice(1, -2)).toEqual(pem("").split("\n").map(() => `+${REDACTED}`));
    expect(lines.slice(-2)).toEqual(["+const after = 1;", " end"]);
    expect(sanitized.source).toMatchObject({ headSha: source.headSha, title: `Add ${REDACTED}` });
    expect(sanitized.source?.files[0].path).toBe(`src/${REDACTED}.ts`);
    expect(sanitizeRecording(sanitized, { secrets: [SERVER_SECRET] })).toEqual(sanitized);
  });
});
