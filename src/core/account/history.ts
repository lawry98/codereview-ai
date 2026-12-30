/**
 * The reviews of an account: one small entry per run in the hash `acct:<acct>:runs`, written when the run is saved and
 * readable long after the run itself has ended. A run belongs to an account exactly when its id is a field there.
 *
 * Notes and tallies hang on that field too: whoever writes one looks for it again afterwards (`commitWrite`), so
 * nothing may remove it and leave them behind. `removeRuns` is therefore the only way out of the history.
 *
 * Server-only. Nothing here knows about sessions: `stillAllowed` comes from the caller.
 */
import { buildRunReport } from "../agent/report";
import { formatIssues, InputError } from "../errors";
import type { ReviewMode } from "../events";
import type { Severity } from "../review/schema";
import type { RunRecording } from "../runs/recording";
import { isShareId, runKey } from "../runs/share";
import type { AccountStore } from "../store/types";
import { commitWrite } from "./commit";
import {
  ACCOUNT_TTL_SECONDS,
  accountPreviewKey,
  accountRunsKey,
  accountTallyKey,
  accountTriageKey,
  FINDING_ID_PATTERN,
} from "./keys";
import { HISTORY_DAYS, MAX_HISTORY_ENTRIES } from "./limits";
import { type HistoryEntry, HistoryEntrySchema, parseRecord, parseRecords, TallyFieldSchema } from "./types";

/** As many as an entry holds. A run keeps far fewer. */
const MAX_ENTRY_FINDINGS = 100;

export interface HistoryEntryOptions {
  /** The mode that was asked for: a run that failed early does not show it in its events. */
  mode?: ReviewMode;
}

/**
 * The entry for a saved run. `stored` must be the run as `saveRun` returned it: its texts are sanitized, and the entry
 * takes them over as they are. Throws `InputError` for a run that has no place in a history (a snippet, a bundled
 * recording).
 */
export function historyEntryOf(stored: RunRecording, options: HistoryEntryOptions = {}): HistoryEntry {
  const { id, createdAt, expiresAt, target, label, provider, model, simulated, source } = stored;
  const report = buildRunReport(stored.events, { label, runBy: { provider, model, simulated, mode: options.mode } });
  const count = (severity: Severity) => report.findings.filter((finding) => finding.severity === severity).length;

  const result = HistoryEntrySchema.safeParse({
    v: 1,
    runId: id,
    createdAt,
    expiresAt,
    target,
    label,
    title: source?.title ?? null,
    status: report.status,
    ...(report.stopReason !== null && report.stopReason !== "finished" && { stoppedEarly: true }),
    simulated,
    provider,
    model,
    mode: report.mode,
    score: report.overallScore,
    critical: count("critical"),
    warning: count("warning"),
    info: count("info"),
    findingIds: [...new Set(report.findings.map((finding) => finding.id))]
      .filter((findingId) => FINDING_ID_PATTERN.test(findingId))
      .slice(0, MAX_ENTRY_FINDINGS),
    durationMs: report.durationMs,
    costUsd: report.costUsd,
    headSha: source?.headSha ?? null,
  });
  if (!result.success) {
    throw new InputError("The run does not fit into a history.", { issues: formatIssues(result.error.issues) });
  }
  return result.data;
}

export interface RecordHistoryOptions {
  /** Whether the session that started the run is still alive. Asked after the entry was written. */
  stillAllowed: () => Promise<boolean>;
  now?: Date;
}

/**
 * Adds a run that is already saved. False when it was no longer allowed: then the entry and the run are both gone, and
 * nobody may be told that the share link works. Throws when the store fails; the run is then still saved.
 */
export async function recordHistory(
  store: AccountStore,
  accountId: string,
  entry: HistoryEntry,
  { stillAllowed, now = new Date() }: RecordHistoryOptions,
): Promise<boolean> {
  const kept = await commitWrite({
    write: () =>
      store.hashSet(accountRunsKey(accountId), entry.runId, entry, { ttlSeconds: ACCOUNT_TTL_SECONDS.runs }),
    stillAllowed,
    undo: () => removeRuns(store, accountId, [entry.runId], { completely: true }),
  });
  // Reading drops what is over the limits. The entry is in either way, and the next reader tries again.
  if (kept) await readHistory(store, accountId, now).catch(() => undefined);
  return kept;
}

/**
 * The entries of an account, newest first: at most `MAX_HISTORY_ENTRIES`, none older than `HISTORY_DAYS`. The others
 * are removed on the way, with their notes; their share links live out their time. An unreadable entry is left out and
 * stays: a newer version may have written it.
 */
export async function readHistory(
  store: AccountStore,
  accountId: string,
  now: Date = new Date(),
): Promise<HistoryEntry[]> {
  const records = parseRecords(HistoryEntrySchema, await store.hashGetAll(accountRunsKey(accountId)));
  // One fixed order, so requests at the same time agree on which ones are the oldest.
  const entries = [...records]
    .flatMap(([field, entry]) => (entry.runId === field ? [{ entry, at: Date.parse(entry.createdAt) }] : []))
    .sort((a, b) => b.at - a.at || (a.entry.runId < b.entry.runId ? -1 : 1))
    .map(({ entry }) => entry);

  const kept = entries.slice(0, MAX_HISTORY_ENTRIES).filter((entry) => !isTooOld(entry, now));
  const over = entries.slice(kept.length).map((entry) => entry.runId);
  if (over.length > 0) await removeRuns(store, accountId, over, { completely: false }).catch(() => undefined);
  return kept;
}

/** What the list of reviews shows; the rest of an entry is for the server. */
const HistoryListItemSchema = HistoryEntrySchema.omit({ v: true, findingIds: true });

export type HistoryListItem = Omit<HistoryEntry, "v" | "findingIds" | "stoppedEarly"> & {
  stoppedEarly: boolean;
  /** Findings with this status. The others are open. */
  resolved: number;
  dismissed: number;
  /** Whether the run and its share link are still there. */
  linkAlive: boolean;
};

/** `readHistory` with how many findings of each review are handled. */
export async function listHistory(
  store: AccountStore,
  accountId: string,
  now: Date = new Date(),
): Promise<HistoryListItem[]> {
  const [entries, tallies] = await Promise.all([
    readHistory(store, accountId, now),
    store.hashGetAll(accountTallyKey(accountId)),
  ]);
  return entries.map((entry) => {
    const tally = parseRecord(TallyFieldSchema, tallies.get(entry.runId));
    return {
      ...HistoryListItemSchema.parse(entry),
      stoppedEarly: entry.stoppedEarly === true,
      resolved: tally?.resolved ?? 0,
      dismissed: tally?.dismissed ?? 0,
      linkAlive: Date.parse(entry.expiresAt) > now.getTime(),
    };
  });
}

/**
 * The entry of one run, or null when it is not in this account's history. The one rule for who owns a run: null looks
 * the same for an unknown, a deleted and somebody else's. `runId` may be any text from a request.
 */
export async function findHistoryEntry(
  store: AccountStore,
  accountId: string,
  runId: string,
  now: Date = new Date(),
): Promise<HistoryEntry | null> {
  if (!isShareId(runId)) return null;
  const entry = parseRecord(HistoryEntrySchema, await store.hashGet(accountRunsKey(accountId), runId));
  return entry === null || entry.runId !== runId || isTooOld(entry, now) ? null : entry;
}

/** What everybody who writes about a run looks at again afterwards. */
export async function isInHistory(store: AccountStore, accountId: string, runId: string): Promise<boolean> {
  return isShareId(runId) && (await store.hashGet(accountRunsKey(accountId), runId)) !== null;
}

/**
 * Deletes one review: entry, notes, tally, preview and share link. False when it is not in
 * this account's history; nothing is touched then. After a failure it can be repeated.
 */
export async function deleteHistoryRun(store: AccountStore, accountId: string, runId: string): Promise<boolean> {
  if (!(await isInHistory(store, accountId, runId))) return false;
  await removeRuns(store, accountId, [runId], { completely: true });
  return true;
}

/** Deletes every review as `deleteHistoryRun` does, unreadable ones included. After a failure it can be repeated. */
export async function deleteHistory(store: AccountStore, accountId: string): Promise<void> {
  const [runs, tallies] = await Promise.all([
    store.hashGetAll(accountRunsKey(accountId)),
    store.hashGetAll(accountTallyKey(accountId)),
  ]);
  // Only what was listed, never the whole hash: a run recorded meanwhile would stay without anyone knowing whose it is.
  await removeRuns(store, accountId, [...new Set([...runs.keys(), ...tallies.keys()])], { completely: true });
}

/** Removes what an account noted on these runs, and the previews, which hold findings of them. */
export async function removeNotes(store: AccountStore, accountId: string, runIds: readonly string[]): Promise<void> {
  await Promise.all([
    ...runIds
      .filter(isShareId)
      .flatMap((runId) => [store.del(accountTriageKey(accountId, runId)), store.del(accountPreviewKey(accountId, runId))]),
    store.hashDelete(accountTallyKey(accountId), runIds),
  ]);
}

/**
 * Takes runs out of the history. `completely`: their share links go too.
 *
 * The entry goes after everything that is found through it, so a removal that failed half-way can be repeated. The notes
 * go once more after it: what was written in between is caught here, and whoever writes later sees that the entry is gone
 * and takes it back.
 */
async function removeRuns(
  store: AccountStore,
  accountId: string,
  runIds: readonly string[],
  { completely }: { completely: boolean },
): Promise<void> {
  const links = completely ? runIds.filter(isShareId) : [];
  await Promise.all([removeNotes(store, accountId, runIds), ...links.map((runId) => store.del(runKey(runId)))]);
  await store.hashDelete(accountRunsKey(accountId), runIds);
  await removeNotes(store, accountId, runIds);
}

function isTooOld(entry: HistoryEntry, now: Date): boolean {
  return now.getTime() - Date.parse(entry.createdAt) > HISTORY_DAYS * 86_400_000;
}
