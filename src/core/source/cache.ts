/**
 * Per-run memoisation for any `CodeSource`. The agent reads the same metadata, listing and files many times in one
 * run (tools, search, the prompt); with GitHub each of those is an API request, so wrap the run's source once with
 * `cachedSource` and share it.
 *
 * Cache entries are promises, so concurrent callers share one in-flight request. A call that rejects (including
 * one aborted by its caller's signal) is evicted, so the next call retries. Results are shared between callers and
 * must be treated as read-only. The cache lives as long as the wrapper: create one per run.
 *
 * `maxFileReads` bounds how many file loads reach the wrapped source over the wrapper's life (cache misses; hits are
 * free), so untrusted repository content cannot steer one run into thousands of GitHub requests. Once the budget is
 * used, uncached reads reject with `FileReadBudgetError` without calling the source. Re-wrapping a cached source
 * returns the same wrapper and the strictest budget wins: a finite `maxFileReads` tightens the shared budget, while an
 * omitted (or `Infinity`) one never loosens or disables it, so no caller can switch a run's budget off by wrapping
 * first.
 */
import { SourceError } from "../errors";
import { normaliseSourcePath } from "./paths";
import type {
  ChangedFile,
  CodeSource,
  FileContent,
  SourceCallOptions,
  SourceFile,
  SourceInfo,
} from "./types";

/** The file-read budget of one wrapper: `max` only ever goes down (strictest wins); `used` counts loads made. */
interface FileReadBudget {
  max: number;
  used: number;
}

/** Every wrapper returned by `cachedSource`, with its (shared, tightenable) file-read budget. */
const cachedSources = new WeakMap<CodeSource, FileReadBudget>();

export interface CachedSourceOptions {
  /**
   * Most `readFile` loads that may reach the wrapped source (cache misses, whether they then succeed or fail); cache
   * hits are free. Floored; NaN or negative means 0. Omitted (or `Infinity`): unlimited. On a re-wrap of a cached
   * source it can only tighten that source's budget (to the minimum of the two), never loosen it.
   */
  maxFileReads?: number;
}

/**
 * The rejection of an uncached `readFile` once the wrapper's file-read budget is used: a `SourceError('unavailable')`
 * that is not retryable (the budget never refills during a run). Its message is fixed and safe to show the model.
 */
export class FileReadBudgetError extends SourceError {
  readonly maxFileReads: number;

  constructor(maxFileReads: number) {
    super(
      "unavailable",
      `This review has used its budget of ${maxFileReads} file reads; work with the files already read.`,
      { retryable: false },
    );
    this.name = "FileReadBudgetError";
    this.maxFileReads = maxFileReads;
  }
}

/** True when `error` is the rejection of a read refused by a `cachedSource` file-read budget. */
export function isFileReadBudgetError(error: unknown): error is FileReadBudgetError {
  return error instanceof FileReadBudgetError;
}

function resolveFileReadBudget(maxFileReads: number | undefined): number {
  if (maxFileReads === undefined) return Number.POSITIVE_INFINITY;
  const whole = Math.floor(maxFileReads);
  return Number.isNaN(whole) ? 0 : Math.max(0, whole);
}

/** True when `source` was returned by `cachedSource`. */
export function isCachedSource(source: CodeSource): boolean {
  return cachedSources.has(source);
}

/**
 * Settles with `promise`, or rejects with `signal.reason` as soon as `signal` aborts, without affecting the shared
 * promise (another caller may still be waiting on it).
 */
function withSignal<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/** One memoised call: concurrent and later callers share the first promise until it rejects. */
class Memo<K, V> {
  private readonly entries = new Map<K, Promise<V>>();

  get(key: K, load: () => Promise<V>, signal: AbortSignal | undefined): Promise<V> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    let promise = this.entries.get(key);
    if (!promise) {
      // The executor turns a synchronous throw from `load` into a rejection (which is then evicted).
      const entry = new Promise<V>((resolve) => resolve(load()));
      promise = entry;
      this.entries.set(key, entry);
      entry.catch(() => {
        if (this.entries.get(key) === entry) this.entries.delete(key);
      });
    }
    return withSignal(promise, signal);
  }
}

/**
 * Wraps `source` so `info`, `changedFiles`, `listFiles` and `readFile` (keyed by normalised path) each hit the
 * underlying source at most once while they succeed. Keeps `kind`. An invalid path rejects with
 * `SourceError('invalid_path')` without calling the source, and does not use the file-read budget. Once
 * `maxFileReads` loads have reached the source, an uncached read rejects with `FileReadBudgetError` (not cached).
 *
 * Returns `source` itself when it is already a cached source; then the strictest budget wins: its budget becomes the
 * minimum of its current one and `maxFileReads` (reads already made count), and an omitted or `Infinity`
 * `maxFileReads` leaves it unchanged. A budget is never loosened or disabled by a later wrap.
 */
export function cachedSource(source: CodeSource, cacheOptions: CachedSourceOptions = {}): CodeSource {
  const requested = resolveFileReadBudget(cacheOptions.maxFileReads);
  const existing = cachedSources.get(source);
  if (existing) {
    existing.max = Math.min(existing.max, requested);
    return source;
  }

  const info = new Memo<"info", SourceInfo>();
  const changedFiles = new Memo<"changedFiles", ChangedFile[] | null>();
  const listFiles = new Memo<"listFiles", SourceFile[]>();
  const files = new Memo<string, FileContent>();
  const budget: FileReadBudget = { max: requested, used: 0 };

  const wrapper: CodeSource = {
    kind: source.kind,

    info(options?: SourceCallOptions): Promise<SourceInfo> {
      return info.get("info", () => source.info(options), options?.signal);
    },

    changedFiles(options?: SourceCallOptions): Promise<ChangedFile[] | null> {
      return changedFiles.get("changedFiles", () => source.changedFiles(options), options?.signal);
    },

    listFiles(options?: SourceCallOptions): Promise<SourceFile[]> {
      return listFiles.get("listFiles", () => source.listFiles(options), options?.signal);
    },

    async readFile(path: string, options?: SourceCallOptions): Promise<FileContent> {
      const normalised = normaliseSourcePath(path);
      // Runs synchronously on a cache miss only, so concurrent misses cannot overshoot the budget.
      const load = () => {
        if (budget.used >= budget.max) throw new FileReadBudgetError(budget.max);
        budget.used++;
        return source.readFile(normalised, options);
      };
      return files.get(normalised, load, options?.signal);
    },
  };

  cachedSources.set(wrapper, budget);
  return wrapper;
}
