import { afterEach, describe, expect, it, vi } from "vitest";

import { getBundledRecording } from "../demo/catalog";
import { InputError } from "../errors";
import { createRunEmitter, type RunEvent, type RunEventInput } from "../events";
import { MAX_REVIEWED_SOURCE_BYTES, omitPatch, type ReviewedFile, type ReviewedSource } from "../source/reviewed";
import { createMemoryStore } from "../store/memory";
import type { KeyValueStore } from "../store/types";
import {
  MAX_RECORDING_BYTES,
  parseRecording,
  recordingByteLength,
  RUN_RECORDING_VERSION,
  type RunRecording,
} from "./recording";
import { REDACTED } from "./sanitize";
import {
  BUNDLED_RECORDING_PREFIX,
  createShareId,
  fitRecording,
  getRun,
  isShareId,
  loadRun,
  MEMORY_STORE_MAX_TTL_SECONDS,
  runKey,
  saveRun,
  SHARE_ID_BYTES,
  SHARE_ID_PATTERN,
} from "./share";

// Real bundled recordings land in P2-T18: serve a stub catalog so these tests do not depend on them.
vi.mock("../demo/catalog", () => ({ getBundledRecording: vi.fn((): RunRecording | null => null) }));

const T0 = Date.parse("2026-12-23T10:00:00.000Z");
const DAY = 24 * 60 * 60;
const THIRTY_DAYS = 30 * DAY;

// Credential-shaped strings are assembled at runtime so the repo never contains a literal one.
const BYOK_KEY = "sk-" + "ant-" + "api03-" + "Q7w8E9r0".repeat(5);
const SERVER_SECRET = "correct-horse-battery-staple-42";

const MALFORMED_IDS = ["../x", "A".repeat(21), "A".repeat(23), "run:x", "", "../../etc/passwd/aaaaaaa", "a b".repeat(7)];

function events(inputs: RunEventInput[], runId = "run_share"): RunEvent[] {
  const out: RunEvent[] = [];
  let tick = 0;
  const emitter = createRunEmitter(runId, (event) => out.push(event), { now: () => new Date(T0 + tick++ * 1000) });
  for (const input of inputs) emitter.emit(input);
  return out;
}

const done: RunEventInput = {
  type: "done",
  summary: "Simulated review: one issue found.",
  overallScore: 6,
  findingCount: 1,
  usage: { inputTokens: 10, outputTokens: 5 },
  provider: "mock",
  model: "mock-1",
  simulated: true,
  durationMs: 12,
  stopReason: "finished",
  steps: 1,
};

function recording(id: string, body: RunEventInput[] = [], overrides: Partial<RunRecording> = {}): RunRecording {
  return {
    v: RUN_RECORDING_VERSION,
    id,
    createdAt: new Date(T0).toISOString(),
    expiresAt: null,
    target: { kind: "demo", slug: "ts-sql-injection" },
    label: "demo/ts-sql-injection",
    provider: "mock",
    model: "mock-1",
    simulated: true,
    events: events([
      { type: "step_started", stepId: "step-1", label: "Read the diff", kind: "tool" },
      { type: "tool_call", stepId: "step-1", callId: "c1", name: "get_pr_diff", input: {} },
      { type: "tool_result", stepId: "step-1", callId: "c1", name: "get_pr_diff", ok: true, summary: "2 files" },
      ...body,
      done,
    ]),
    ...overrides,
  };
}

/** A store of the given kind that records every call (and, optionally, ignores TTLs like a misbehaving backend). */
function spyStore(kind: KeyValueStore["kind"], opts: { now?: () => number; ignoreTtl?: boolean } = {}) {
  const inner = createMemoryStore({ now: opts.now });
  const store: KeyValueStore = {
    kind,
    get: vi.fn((key: string) => inner.get(key)) as KeyValueStore["get"],
    set: vi.fn((key: string, value: unknown, setOpts?: { ttlSeconds?: number }) =>
      inner.set(key, value, opts.ignoreTtl ? undefined : setOpts),
    ),
    incr: vi.fn(inner.incr),
    del: vi.fn(inner.del),
  };
  return store;
}

function expectUntouched(store: KeyValueStore): void {
  for (const method of [store.get, store.set, store.incr, store.del]) expect(method).not.toHaveBeenCalled();
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(getBundledRecording).mockReset();
});

describe("share ids", () => {
  it("creates 1,000 distinct ids that match the pattern and never start with the bundled prefix", () => {
    const ids = Array.from({ length: 1000 }, () => createShareId());
    expect(new Set(ids).size).toBe(1000);
    for (const id of ids) {
      expect(id).toMatch(SHARE_ID_PATTERN);
      expect(isShareId(id)).toBe(true);
      expect(id.startsWith(BUNDLED_RECORDING_PREFIX)).toBe(false);
    }
  });

  it("encodes 16 bytes from crypto.getRandomValues as unpadded base64url", () => {
    const bytes = Uint8Array.from({ length: SHARE_ID_BYTES }, (_, i) => (i * 37 + 251) & 0xff);
    const spy = vi.spyOn(globalThis.crypto, "getRandomValues").mockImplementation(<T extends ArrayBufferView | null>(
      array: T,
    ): T => {
      (array as unknown as Uint8Array).set(bytes);
      return array;
    });
    const id = createShareId();
    expect(spy).toHaveBeenCalledTimes(1);
    expect((spy.mock.calls[0][0] as Uint8Array).byteLength).toBe(16);
    expect(id).toBe(Buffer.from(bytes).toString("base64url"));
    expect(id).toHaveLength(22);
  });

  it("draws again when the random id would start with the bundled prefix", () => {
    const demoShaped = new Uint8Array(Buffer.from(`${BUNDLED_RECORDING_PREFIX}${"A".repeat(17)}`, "base64url"));
    const fallback = new Uint8Array(SHARE_ID_BYTES).fill(7);
    const draws = [demoShaped, fallback];
    const spy = vi.spyOn(globalThis.crypto, "getRandomValues").mockImplementation(<T extends ArrayBufferView | null>(
      array: T,
    ): T => {
      (array as unknown as Uint8Array).set(draws.shift() ?? fallback);
      return array;
    });
    const id = createShareId();
    expect(spy).toHaveBeenCalledTimes(2);
    expect(id).toBe(Buffer.from(fallback).toString("base64url"));
  });

  it("recognises share ids only", () => {
    expect(isShareId("abcdefghijklmnopqrstu_")).toBe(true);
    expect(isShareId("ABCDEFGHIJKLMNOPQRSTU-")).toBe(true);
    for (const bad of [...MALFORMED_IDS, `${BUNDLED_RECORDING_PREFIX}${"a".repeat(17)}`, 42, null, undefined]) {
      expect(isShareId(bad)).toBe(false);
    }
  });

  it("namespaces store keys", () => {
    expect(runKey("abcdefghijklmnopqrstu_")).toBe("run:abcdefghijklmnopqrstu_");
  });
});

describe("saveRun / loadRun", () => {
  it("round-trips a run with expiresAt set from the effective TTL", async () => {
    const store = createMemoryStore({ now: () => T0 });
    const id = createShareId();
    const run = recording(id);
    const result = await saveRun(store, run, { ttlSeconds: 3600, secrets: [], now: new Date(T0) });
    const expiresAt = new Date(T0 + 3600 * 1000).toISOString();
    expect(result).toEqual({ saved: true, expiresAt, recording: { ...run, expiresAt } });
    expect(await loadRun(store, id, { now: new Date(T0) })).toEqual({ ...run, expiresAt });
  });

  it("hands the configured TTL to a shared store and caps it at 24 h on the memory store", async () => {
    const shared = spyStore("upstash");
    const sharedId = createShareId();
    const sharedResult = await saveRun(shared, recording(sharedId), {
      ttlSeconds: THIRTY_DAYS,
      secrets: [],
      now: new Date(T0),
    });
    expect(shared.set).toHaveBeenCalledWith(runKey(sharedId), expect.objectContaining({ id: sharedId }), {
      ttlSeconds: THIRTY_DAYS,
    });
    expect(sharedResult).toMatchObject({ saved: true, expiresAt: new Date(T0 + THIRTY_DAYS * 1000).toISOString() });

    const memory = spyStore("memory");
    const memoryId = createShareId();
    const memoryResult = await saveRun(memory, recording(memoryId), {
      ttlSeconds: THIRTY_DAYS,
      secrets: [],
      now: new Date(T0),
    });
    expect(memory.set).toHaveBeenCalledWith(runKey(memoryId), expect.anything(), {
      ttlSeconds: MEMORY_STORE_MAX_TTL_SECONDS,
    });
    expect(memoryResult).toMatchObject({ saved: true, expiresAt: new Date(T0 + DAY * 1000).toISOString() });

    const short = spyStore("memory");
    await saveRun(short, recording(createShareId()), { ttlSeconds: 60, secrets: [] });
    expect(short.set).toHaveBeenCalledWith(expect.any(String), expect.anything(), { ttlSeconds: 60 });
  });

  it("returns null once the store's TTL has passed (memory store fake clock)", async () => {
    let clock = T0;
    const store = createMemoryStore({ now: () => clock });
    const id = createShareId();
    await saveRun(store, recording(id), { ttlSeconds: 3600, secrets: [], now: new Date(clock) });

    clock = T0 + 3599 * 1000;
    expect(await loadRun(store, id, { now: new Date(clock) })).not.toBeNull();
    clock = T0 + 3600 * 1000;
    expect(await loadRun(store, id, { now: new Date(clock) })).toBeNull();
  });

  it("treats a run past its expiresAt as gone even when the store still holds it", async () => {
    const store = spyStore("upstash", { ignoreTtl: true });
    const id = createShareId();
    await saveRun(store, recording(id), { ttlSeconds: 60, secrets: [], now: new Date(T0) });
    expect(await loadRun(store, id, { now: new Date(T0 + 59_000) })).not.toBeNull();
    expect(await loadRun(store, id, { now: new Date(T0 + 60_000) })).toBeNull();
  });

  it("never stores the secrets it was given, nor key-shaped strings", async () => {
    const store = createMemoryStore({ now: () => T0 });
    const id = createShareId();
    const patterned = "gh" + "p_" + "a1B2c3D4e5".repeat(4);
    const run = recording(
      id,
      [
        {
          type: "tool_call",
          stepId: "step-1",
          callId: "c2",
          name: "search_code",
          input: { query: `token=${BYOK_KEY}`, nested: [{ secret: SERVER_SECRET }] },
        },
        {
          type: "tool_result",
          stepId: "step-1",
          callId: "c2",
          name: "search_code",
          ok: true,
          summary: `found ${patterned}`,
        },
      ],
      { label: `review with ${SERVER_SECRET}` },
    );
    await saveRun(store, run, { ttlSeconds: 3600, secrets: [BYOK_KEY, SERVER_SECRET, null], now: new Date(T0) });

    const raw = JSON.stringify(await store.get(runKey(id)));
    for (const secret of [BYOK_KEY, SERVER_SECRET, patterned]) expect(raw).not.toContain(secret);
    expect(raw).toContain(REDACTED);
    expect(parseRecording(JSON.parse(raw))).not.toBeNull();
  });

  it("refuses runs above MAX_RECORDING_BYTES without writing", async () => {
    const store = spyStore("upstash");
    const big = recording(createShareId(), [
      {
        type: "tool_call",
        stepId: "step-1",
        callId: "c2",
        name: "read_file",
        input: { blob: "x".repeat(MAX_RECORDING_BYTES) },
      },
    ]);
    expect(await saveRun(store, big, { ttlSeconds: 60, secrets: [] })).toEqual({ saved: false, reason: "too_large" });
    expect(store.set).not.toHaveBeenCalled();
  });

  it("rejects ids that are not share ids and bad TTLs before touching the store", async () => {
    const store = spyStore("upstash");
    for (const id of ["demo-ts-sql-injection", "rec_1", `${BUNDLED_RECORDING_PREFIX}${"a".repeat(17)}`]) {
      await expect(saveRun(store, recording(id), { ttlSeconds: 60, secrets: [] })).rejects.toBeInstanceOf(InputError);
    }
    for (const ttlSeconds of [0, -1, 1.5, Number.NaN]) {
      await expect(saveRun(store, recording(createShareId()), { ttlSeconds, secrets: [] })).rejects.toBeInstanceOf(
        RangeError,
      );
    }
    expectUntouched(store);
  });

  it("returns null for corrupt values, wrong versions and runs stored under another id", async () => {
    const store = createMemoryStore({ now: () => T0 });
    const valid = recording(createShareId());

    const cases: Array<[string, unknown]> = [
      [createShareId(), "not a recording"],
      [createShareId(), { ...valid, v: 2 }],
      [createShareId(), { ...valid, events: [] }],
      [createShareId(), 12],
      // A valid run, but stored under a key that is not its own id.
      [createShareId(), valid],
    ];
    for (const [id, value] of cases) {
      await store.set(runKey(id), value);
      expect(await loadRun(store, id)).toBeNull();
    }
    expect(await loadRun(store, createShareId())).toBeNull();
  });

  it("never sends malformed ids to the store", async () => {
    const store = spyStore("upstash");
    for (const id of [...MALFORMED_IDS, `${BUNDLED_RECORDING_PREFIX}${"a".repeat(17)}`]) {
      expect(await loadRun(store, id)).toBeNull();
    }
    expectUntouched(store);
  });
});

describe("getRun", () => {
  it("resolves demo-<slug> through the bundled catalog without touching the store", async () => {
    const bundled = { ...recording("demo-ts-sql-injection"), expiresAt: null };
    vi.mocked(getBundledRecording).mockImplementation((id) => (id === bundled.id ? bundled : null));
    const store = spyStore("upstash");

    expect(await getRun("demo-ts-sql-injection", { store })).toEqual(bundled);
    expect(await getRun("demo-nope", { store })).toBeNull();
    // A 22-character demo id is still a bundled id, never a stored run.
    expect(await getRun(`${BUNDLED_RECORDING_PREFIX}${"a".repeat(17)}`, { store })).toBeNull();
    expect(getBundledRecording).toHaveBeenCalledWith("demo-ts-sql-injection");
    expectUntouched(store);
  });

  it("loads share ids from the store", async () => {
    const store = createMemoryStore({ now: () => T0 });
    const id = createShareId();
    const run = recording(id);
    await saveRun(store, run, { ttlSeconds: 3600, secrets: [], now: new Date(T0) });

    expect(await getRun(id, { store, now: new Date(T0) })).toEqual({
      ...run,
      expiresAt: new Date(T0 + 3600 * 1000).toISOString(),
    });
    expect(await getRun(createShareId(), { store })).toBeNull();
    expect(getBundledRecording).not.toHaveBeenCalled();
  });

  it("returns null for anything else without touching the store or the catalog", async () => {
    const store = spyStore("upstash");
    for (const id of [...MALFORMED_IDS, "rec_1", "x".repeat(65)]) {
      expect(await getRun(id, { store })).toBeNull();
    }
    expectUntouched(store);
    expect(getBundledRecording).not.toHaveBeenCalled();
  });
});

describe("fitRecording", () => {
  const file = (path: string, chars: number): ReviewedFile => ({
    path,
    previousPath: null,
    status: "modified",
    additions: 1,
    deletions: 0,
    patch: "+".repeat(chars),
    omitted: null,
    truncated: false,
  });
  const source: ReviewedSource = {
    headSha: "3f2a9c41d0b7e6583a1c4d9e2f70b8865d1ac394",
    title: "Sign users in with a JWT",
    files: [file("small.ts", 100), file("found.ts", 5_000), file("big.ts", 3_000), file("middle.ts", 1_000)],
    moreFiles: false,
  };
  const found: RunEventInput = {
    type: "finding",
    finding: {
      id: "f1",
      category: "bug",
      severity: "warning",
      file: "found.ts",
      line: 1,
      endLine: null,
      issue: "Wrong",
      suggestion: "Right",
      fixedCode: null,
    },
  };
  const failed: RunEventInput = { type: "error", code: "provider_auth", message: "Rejected", retryable: false };
  const run = recording("rec_1", [found], { source });
  const size = recordingByteLength(run);
  /** Paths that still have a patch. */
  const kept = (fitted: RunRecording | null) =>
    fitted?.source?.files.flatMap(({ path, patch }) => (patch === null ? [] : [path]));

  it("returns a run that fits as it is", () => {
    expect(fitRecording(run, size)).toBe(run);
    const plain = recording("rec_1");
    expect(fitRecording(plain)).toEqual(plain);
  });

  it("gives up patches, the largest first and that of a file with a finding last", () => {
    expect(kept(fitRecording(run, size - 1))).toEqual(["small.ts", "found.ts", "middle.ts"]);
    expect(kept(fitRecording(run, size - 3_100))).toEqual(["small.ts", "found.ts"]);
    expect(kept(fitRecording(run, size - 4_050))).toEqual(["found.ts"]);
    expect(kept(fitRecording(run, size - 4_200))).toEqual([]);
  });

  it("keeps everything else, in order, and never goes over the limit", () => {
    for (let maxBytes = size; maxBytes > size - 9_000; maxBytes -= 97) {
      const fitted = fitRecording(run, maxBytes);
      expect(fitted && parseRecording(fitted)).toEqual(fitted);
      expect(recordingByteLength(fitted!)).toBeLessThanOrEqual(maxBytes);
      expect(fitted).toMatchObject({ events: run.events, source: { headSha: source.headSha, title: source.title } });
      expect(fitted?.source?.files).toEqual(
        source.files.map((entry, index) =>
          fitted?.source?.files[index].patch === null ? omitPatch(entry, "budget") : entry,
        ),
      );
    }
    expect(run.source).toEqual(source);
  });

  it("then gives up the list of files, then the source, and then the run", () => {
    const bare = recording("rec_1", [found]);
    const listless = { ...source, files: [], moreFiles: true };
    const withoutPatches = recordingByteLength({ ...run, source: { ...source, files: source.files.map((f) => omitPatch(f, "budget")) } });
    expect(fitRecording(run, withoutPatches)?.source?.files).toHaveLength(4);
    expect(fitRecording(run, withoutPatches - 1)).toEqual({ ...bare, source: listless });
    const listlessSize = recordingByteLength({ ...bare, source: listless });
    expect(fitRecording(run, listlessSize)?.source).toEqual(listless);
    expect(fitRecording(run, listlessSize - 1)).toEqual(bare);
    expect("source" in fitRecording(run, listlessSize - 1)!).toBe(false);
    expect(fitRecording(run, recordingByteLength(bare) - 1)).toBeNull();
  });

  it("does not claim missing files for a repository", () => {
    const repository = recording("rec_1", [], { source: { ...source, title: null, files: [] } });
    const fitted = fitRecording(repository, recordingByteLength(repository) - 1);
    expect(fitted).toEqual(recording("rec_1"));
  });

  it("never keeps the source of a failed run", () => {
    const body = { events: events([found, failed]) };
    expect(fitRecording(recording("rec_1", [], { ...body, source }))).toEqual(recording("rec_1", [], body));
  });

  it("stores a failed run without its source, and a finished one with it", async () => {
    const store = createMemoryStore({ now: () => T0 });
    const options = { ttlSeconds: 3600, secrets: [], now: new Date(T0) };
    const failedId = createShareId();
    const failedResult = await saveRun(store, recording(failedId, [], { events: events([failed]), source }), options);
    expect(failedResult.saved && "source" in failedResult.recording).toBe(false);
    expect(JSON.stringify(await store.get(runKey(failedId)))).not.toContain(source.headSha);

    const id = createShareId();
    const result = await saveRun(store, recording(id, [found], { source }), options);
    expect(result.saved && result.recording.source).toEqual(source);
    expect((await loadRun(store, id, { now: new Date(T0) }))?.source).toEqual(source);
  });

  it("saves the findings of a run whose patches do not fit next to its events", async () => {
    const store = createMemoryStore({ now: () => T0 });
    const large = { ...source, files: Array.from({ length: 12 }, (_, i) => file(`f${i}.ts`, 20_000)).concat(file("found.ts", 20_000)) };
    expect(large.files.length * 20_000).toBeLessThan(MAX_REVIEWED_SOURCE_BYTES);
    const blob: RunEventInput = { type: "tool_call", stepId: "s", callId: "c", name: "x", input: "x".repeat(MAX_RECORDING_BYTES - 60_000) };
    const id = createShareId();
    const result = await saveRun(store, recording(id, [blob, found], { source: large }), { ttlSeconds: 60, secrets: [] });
    if (!result.saved) throw new Error("expected the run to be saved");
    expect(recordingByteLength(result.recording)).toBeLessThanOrEqual(MAX_RECORDING_BYTES);
    expect(kept(result.recording)).toContain("found.ts");
    expect(kept(result.recording)!.length).toBeLessThan(13);
    expect(result.recording.events.some((event) => event.type === "finding")).toBe(true);
    expect(await store.get(runKey(id))).toEqual(result.recording);
  });
});
