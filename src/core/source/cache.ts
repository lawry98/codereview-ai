/**
 * Per-run memoisation for any `CodeSource`. The agent reads the same metadata, listing and files many times in one
 * run (tools, search, the prompt); with GitHub each of those is an API request, so wrap the run's source once with
 * `cachedSource` and share it.
 *
 * Cache entries are promises, so concurrent callers share one in-flight request. A call that rejects (including
 * one aborted by its caller's signal) is evicted, so the next call retries. Results are shared between callers and
 * must be treated as read-only. The cache lives as long as the wrapper: create one per run.
 */
import { normaliseSourcePath } from "./paths";
import type {
  ChangedFile,
  CodeSource,
  FileContent,
  SourceCallOptions,
  SourceFile,
  SourceInfo,
} from "./types";

const cachedSources = new WeakSet<CodeSource>();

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
 * underlying source at most once while they succeed. Keeps `kind`. Returns `source` itself when it is already a
 * cached source. An invalid path rejects with `SourceError('invalid_path')` without calling the source.
 */
export function cachedSource(source: CodeSource): CodeSource {
  if (isCachedSource(source)) return source;

  const info = new Memo<"info", SourceInfo>();
  const changedFiles = new Memo<"changedFiles", ChangedFile[] | null>();
  const listFiles = new Memo<"listFiles", SourceFile[]>();
  const files = new Memo<string, FileContent>();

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
      return files.get(normalised, () => source.readFile(normalised, options), options?.signal);
    },
  };

  cachedSources.add(wrapper);
  return wrapper;
}
