/**
 * The reviews on the pictures of a signed-in person: real runs of the Mock provider on the pull requests of
 * `record-account-screens.mjs`, saved with the app's own functions and dated back over some weeks. They stay what they
 * are, simulated, so the pages mark them as such.
 *
 *     node --import tsx scripts/record-account-history.ts <plan>
 *
 * Started by `record-account-screens.mjs`, with the environment of the harness: requests to GitHub go to the fake one,
 * and nothing else outside this machine can be reached. `<plan>` is JSON, see `Plan`. Prints the id of the newest review.
 */
import { historyEntryOf, recordHistory } from "../src/core/account/history";
import { setFindingStatus } from "../src/core/account/triage";
import { reviewTarget } from "../src/core/agent/review-target";
import type { ReviewMode } from "../src/core/events";
import { formatTargetLabel } from "../src/core/github/url";
import { createProvider } from "../src/core/llm";
import { createRunRecorder } from "../src/core/runs/recording";
import { redactReviewedSource } from "../src/core/runs/redact-patch";
import { createShareId, saveRun } from "../src/core/runs/share";
import type { ReviewedSource } from "../src/core/source/reviewed";
import { createUpstashStore } from "../src/core/store/upstash";

interface PlannedReview {
  url: string;
  daysAgo: number;
  mode?: ReviewMode;
  /** What the person noted on its findings, in their order. */
  marks?: ("resolved" | "dismissed" | null)[];
}

interface Plan {
  accountId: string;
  store: { url: string; token: string };
  /** Newest first. */
  reviews: PlannedReview[];
}

const DAY = 86_400_000;
const SHARE_DAYS = 30;
const EVENT_MS = 400;

async function main(): Promise<void> {
  const { accountId, store: address, reviews } = JSON.parse(process.argv[2] ?? "") as Plan;
  const provider = createProvider({ provider: "mock" });
  const store = createUpstashStore(address);
  const now = Date.now();
  let newest = "";

  // Oldest first, as they would have come.
  for (const { url, daysAgo, mode, marks = [] } of [...reviews].reverse()) {
    const recorder = createRunRecorder();
    const seen: ReviewedSource[] = [];
    const { target } = await reviewTarget(
      { url },
      { provider, mode, publicOnly: true, emit: recorder.sink, onSource: (reviewed) => void seen.push(reviewed) },
    );
    const createdAt = new Date(now - daysAgo * DAY);
    const id = createShareId();
    const at = (index: number) => new Date(createdAt.getTime() + index * EVENT_MS).toISOString();
    const saved = await saveRun(
      store,
      {
        v: 1,
        id,
        createdAt: createdAt.toISOString(),
        expiresAt: null,
        target,
        label: formatTargetLabel(target),
        provider: provider.id,
        model: provider.model,
        simulated: provider.simulated,
        events: recorder.events().map((event, index) => ({ ...event, runId: id, ts: at(index) })),
        ...(seen[0] === undefined ? {} : { source: redactReviewedSource(seen[0], []) }),
      },
      { ttlSeconds: SHARE_DAYS * 86_400, secrets: [], now: createdAt },
    );
    if (!saved.saved) throw new Error(`The review of ${url} is too large.`);
    const entry = historyEntryOf(saved.recording, { mode });
    await recordHistory(store, accountId, entry, { stillAllowed: async () => true, now: new Date(now) });
    for (const [index, status] of marks.entries()) {
      const findingId = entry.findingIds[index];
      if (status === null || findingId === undefined) continue;
      await setFindingStatus(store, { accountId, runId: id, findingId, status, now: createdAt });
    }
    newest = id;
  }
  console.log(newest);
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    console.error(error);
    process.exit(1);
  },
);
