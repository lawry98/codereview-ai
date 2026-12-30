/**
 * Reviews for the history of an account, in several amounts. They are made with the app's own code: the Mock provider
 * reviews pull requests of the fake GitHub, the runs are saved, recorded and noted on through the same functions the
 * routes use, and what is then in the store is written to a file, for `fake-upstash.mjs` to load.
 *
 * A Mock run is a simulated one, and a history of those alone would never show a cost. So most of the runs are changed
 * to look like those of a real model. That is for the pages under test only: the texts say what the patterns found.
 *
 *     node --import tsx scripts/e2e/seed.ts <file>      (started by `lib/seeds.mjs`, with the server's environment)
 */
import { writeFile } from "node:fs/promises";

import { historyEntryOf, recordHistory } from "../../src/core/account/history";
import { addComment, setFindingStatus, writePostedMarks } from "../../src/core/account/triage";
import { reviewTarget } from "../../src/core/agent/review-target";
import type { ReviewMode, RunEvent } from "../../src/core/events";
import { formatTargetLabel } from "../../src/core/github/url";
import { createProvider } from "../../src/core/llm";
import { createRunRecorder, type RunRecording } from "../../src/core/runs/recording";
import { redactReviewedSource } from "../../src/core/runs/redact-patch";
import { createShareId, runKey, saveRun } from "../../src/core/runs/share";
import type { ReviewedSource } from "../../src/core/source/reviewed";
import { createFakeUpstash } from "../../src/core/store/fake-upstash";
import { createUpstashStore } from "../../src/core/store/upstash";

const DAY = 86_400_000;
const SHARE_DAYS = 30;
const NOW = Date.now();
/** Whose reviews these are. The harness puts another id in its place for somebody else. */
const ACCOUNT_ID = "1";

type Kind = "real" | "unpriced" | "simulated" | "failed";
interface Plan {
  /** What was reviewed: an address, or the slug of an example. */
  input: string;
  mode?: ReviewMode;
  kind?: Kind;
  daysAgo: number;
  /** How many of its findings are resolved, and how many dismissed. */
  resolved?: number;
  dismissed?: number;
  comments?: string[];
  posted?: boolean;
}

const pull = (name: string, number: number) => `https://github.com/e2e-public/${name}/pull/${number}`;

/** The change with every kind of file, first in every list: its page has the most to show. */
const NEWEST: Plan = { input: pull("storefront", 418), daysAgo: 0.05 };

/** 27 reviews in 13 weeks. One failed, two have no known price, two are simulated. */
const TYPICAL: Plan[] = [
  { ...NEWEST, resolved: 1, dismissed: 1, comments: ["Asked the team about this one. The filter came with the last release.", "Fixed in the next change."] },
  { input: pull("projects-api", 418), daysAgo: 1.1, resolved: 1, posted: true },
  { input: pull("projects-api", 417), daysAgo: 2.2, mode: "multi-agent" },
  { input: "demo:ts-sql-injection", daysAgo: 3, mode: "multi-agent", resolved: 1 },
  { input: "https://github.com/e2e-public/storefront", daysAgo: 4.5 },
  { input: pull("projects-api", 415), daysAgo: 6 },
  { input: pull("storefront", 501), daysAgo: 8, kind: "unpriced" },
  { input: pull("projects-api", 414), daysAgo: 9, kind: "failed" },
  { input: pull("docs", 12), daysAgo: 11, resolved: 1 },
  { input: pull("projects-api", 411), daysAgo: 13, mode: "multi-agent", dismissed: 1 },
  { input: "demo:js-jwt-decode", daysAgo: 15, kind: "simulated" },
  { input: pull("projects-api", 410), daysAgo: 18 },
  { input: pull("storefront", 418), daysAgo: 21, resolved: 2 },
  { input: pull("platform", 7), daysAgo: 25, mode: "multi-agent" },
  { input: pull("projects-api", 407), daysAgo: 29 },
  { input: pull("projects-api", 406), daysAgo: 33, resolved: 1 },
  { input: pull("docs", 12), daysAgo: 36, kind: "unpriced" },
  { input: "https://github.com/e2e-public/storefront", daysAgo: 41, mode: "multi-agent" },
  { input: pull("projects-api", 403), daysAgo: 45, resolved: 1, dismissed: 1 },
  { input: "demo:py-pagination-off-by-one", daysAgo: 50, kind: "simulated" },
  { input: pull("projects-api", 402), daysAgo: 54 },
  { input: pull("storefront", 501), daysAgo: 58, resolved: 1 },
  { input: pull("projects-api", 401), daysAgo: 63 },
  { input: "demo:go-path-traversal", daysAgo: 67 },
  { input: pull("projects-api", 399), daysAgo: 72, mode: "multi-agent" },
  { input: pull("projects-api", 398), daysAgo: 77, resolved: 2 },
  { input: pull("storefront", 418), daysAgo: 82, dismissed: 1 },
];

const PLANS: Record<string, Plan[]> = {
  none: [],
  one: [NEWEST],
  /** As close together as possible, so they are in one week unless that has just begun. */
  week: [NEWEST, { input: pull("projects-api", 418), daysAgo: 0.1, resolved: 1 }, { input: pull("projects-api", 417), daysAgo: 0.15 }],
  typical: TYPICAL,
  /** The most that is kept: 300, over a year. */
  full: Array.from({ length: 300 }, (_, index) => {
    const plan = TYPICAL[index % TYPICAL.length];
    return { ...plan, comments: undefined, posted: false, daysAgo: 0.05 + index * 1.2 };
  }),
  simulated: TYPICAL.slice(0, 9).map((plan) => ({ ...plan, kind: "simulated" as const, posted: false })),
  /** A few for somebody else, about repositories that nobody shares. */
  other: [
    { input: "https://github.com/mira-k/notes/pull/1", daysAgo: 0.5, resolved: 1, comments: ["A private note of mira-k."] },
    { input: "https://github.com/mira-k/notes/pull/2", daysAgo: 2 },
  ],
};

// --- Real runs of the Mock provider, one for each thing that is reviewed ------------------------------------------

interface BaseRun {
  events: RunEvent[];
  source: ReviewedSource | null;
  target: RunRecording["target"];
  label: string;
}

const bases = new Map<string, Promise<BaseRun>>();

function baseRun({ input, mode = "single-agent" }: Plan): Promise<BaseRun> {
  const key = `${mode} ${input}`;
  let run = bases.get(key);
  if (run === undefined) bases.set(key, (run = review(input, mode)));
  return run;
}

async function review(input: string, mode: ReviewMode): Promise<BaseRun> {
  const recorder = createRunRecorder();
  const seen: ReviewedSource[] = [];
  const { target } = await reviewTarget(input.startsWith("demo:") ? { demo: input.slice(5) } : { url: input }, {
    provider: createProvider({ provider: "mock" }),
    mode,
    emit: recorder.sink,
    publicOnly: true,
    onSource: (reviewed) => void seen.push(redactReviewedSource(reviewed, [])),
  });
  return { events: recorder.events(), source: seen[0] ?? null, target, label: formatTargetLabel(target) };
}

// --- One planned review ------------------------------------------------------------------------------------------

const MOCK = { provider: "mock", model: "mock-1", simulated: true } as const;
const PRICED = { provider: "anthropic", model: "claude-opus-5-6", simulated: false } as const;
const UNPRICED = { provider: "openai", model: "gpt-5-mini", simulated: false } as const;

const runBy = (kind: Kind) => (kind === "simulated" ? MOCK : kind === "unpriced" ? UNPRICED : PRICED);

/** "Simulated ...:" is what the Mock provider says about itself. */
const plainWords = (text: string) => text.replace(/^Simulated[^:]*:\s*/, "").replace(/^./, (first) => first.toUpperCase());

function eventsOf(base: BaseRun, kind: Kind, createdAt: number, seed: number): RunEvent[] {
  const runId = crypto.randomUUID();
  const seconds = 35 + (seed % 7) * 19;
  const step = (seconds * 1000) / base.events.length;
  const events = base.events.map(
    (event, index): RunEvent => ({ ...event, runId, ts: new Date(createdAt + Math.round(index * step)).toISOString() }),
  );
  if (kind === "simulated") return events;
  if (kind === "failed") {
    const kept = events
      .filter(({ type }) => type === "step_started" || type === "tool_call" || type === "tool_result")
      .map((event, seq): RunEvent => ({ ...event, seq }));
    const { v, ts } = events[kept.length];
    const message = "The AI provider is not available right now.";
    return [...kept, { v, runId, ts, seq: kept.length, type: "error", code: "provider_unavailable", message, retryable: true }];
  }
  return events.map((event): RunEvent => {
    if (event.type === "verdict") return { ...event, reason: plainWords(event.reason) };
    if (event.type !== "done") return event;
    return {
      ...event,
      ...runBy(kind),
      summary: plainWords(event.summary),
      durationMs: seconds * 1000,
      usage: { inputTokens: 18_000 + seed * 700, outputTokens: 1_900 + seed * 60 },
      ...(kind === "real" ? { costUsd: Number((0.004 + ((seed * 37) % 50) / 400).toFixed(4)) } : {}),
    };
  });
}

type Store = ReturnType<typeof createUpstashStore>;

async function carryOut(store: Store, plan: Plan, seed: number): Promise<void> {
  const base = await baseRun(plan);
  const kind = plan.kind ?? "real";
  const createdAt = new Date(NOW - Math.round(plan.daysAgo * DAY));
  const id = createShareId();
  const result = await saveRun(
    store,
    {
      v: 1,
      id,
      createdAt: createdAt.toISOString(),
      expiresAt: null,
      target: base.target,
      label: base.label,
      ...runBy(kind),
      events: eventsOf(base, kind, createdAt.getTime(), seed),
      ...(base.source === null ? {} : { source: base.source }),
    },
    { ttlSeconds: SHARE_DAYS * 86_400, secrets: [], now: createdAt },
  );
  if (!result.saved) throw new Error(`The run of ${plan.input} is too large.`);
  const entry = historyEntryOf(result.recording, { mode: plan.mode });
  await recordHistory(store, ACCOUNT_ID, entry, { stillAllowed: async () => true, now: new Date(NOW) });

  const at = { accountId: ACCOUNT_ID, runId: id, now: new Date(Math.min(createdAt.getTime() + 3_600_000, NOW)) };
  const { resolved = 0, dismissed = 0, comments = [] } = plan;
  // The last findings: those at the top of a list are the ones that people look at first, and post.
  const handled = [...entry.findingIds].reverse();
  for (const [index, findingId] of handled.slice(0, resolved + dismissed).entries()) {
    await setFindingStatus(store, { ...at, findingId, status: index < resolved ? "resolved" : "dismissed" });
  }
  for (const text of comments) await addComment(store, { ...at, findingId: handled[0], text, secrets: [] });
  if (plan.posted && entry.target.kind === "github_pr") {
    const { owner, repo, number } = entry.target;
    const url = `https://github.com/${owner}/${repo}/pull/${number}#pullrequestreview-1`;
    await writePostedMarks(store, { ...at, entry, findingIds: entry.findingIds.slice(0, 1), state: "posted", postId: id, url });
  }
}

// --- All states ---------------------------------------------------------------------------------------------------

interface StoredRecord {
  key: string;
  value: string | [string, string][];
  /** Seconds. */
  ttl: number;
}

async function seed(plans: readonly Plan[]): Promise<StoredRecord[]> {
  const upstash = createFakeUpstash();
  const outside = globalThis.fetch;
  globalThis.fetch = (input, init) =>
    String(input instanceof Request ? input.url : input).startsWith(upstash.url) ? upstash.fetch(input, init) : outside(input, init);
  try {
    const store = createUpstashStore({ url: upstash.url, token: upstash.token });
    // Oldest first, as they would have come.
    for (const [index, plan] of [...plans].reverse().entries()) await carryOut(store, plan, index);

    const records = JSON.parse(upstash.dump()) as [string, StoredRecord["value"]][];
    return records.flatMap(([key, value]) => {
      let ttl = Math.ceil(upstash.ttl(key) ?? 86_400);
      if (key.startsWith(runKey("")) && typeof value === "string") {
        // A run that is over goes: its entry stays, its link does not work any more.
        ttl = Math.floor((Date.parse((JSON.parse(value) as { expiresAt: string }).expiresAt) - NOW) / 1000);
      }
      return ttl > 0 ? [{ key, value, ttl }] : [];
    });
  } finally {
    globalThis.fetch = outside;
  }
}

async function main(): Promise<void> {
  const file = process.argv[2];
  if (file === undefined) throw new Error("Usage: seed.ts <file>");
  const seeds: Record<string, StoredRecord[]> = {};
  for (const [name, plans] of Object.entries(PLANS)) seeds[name] = await seed(plans);
  await writeFile(file, JSON.stringify({ accountId: ACCOUNT_ID, madeAt: NOW, seeds }));
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    console.error(error);
    process.exit(1);
  },
);
