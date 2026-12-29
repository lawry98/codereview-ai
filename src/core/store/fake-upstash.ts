/**
 * An Upstash REST server for tests, as a replacement for `fetch`: the real SDK talks to it, so a test covers the adapter,
 * the SDK and the form of the answers. It knows the commands the adapter sends, with Redis' own rules for lifetimes and
 * for keys of the wrong type, and fails for every other command. Not used by the product.
 */

type Value = string | Map<string, string>;
type Reply = string | number | null | Reply[];

export interface FakeUpstashOptions {
  /** Clock in epoch milliseconds. Defaults to `Date.now`. */
  now?: () => number;
}

export interface FakeUpstash {
  /** Give it to `vi.stubGlobal("fetch", ...)`. Any other host than `url` is refused. */
  fetch: typeof fetch;
  /** Address and token for `createUpstashStore`, or for the two environment variables. */
  url: string;
  token: string;
  /** Every command in the order it was carried out: `["HSET", "key", "field", "value"]`. */
  commands: string[][];
  /** The keys that are there now. */
  keys: () => string[];
  /** Seconds until `key` expires; null when it never does, or is not there. */
  ttl: (key: string) => number | null;
  /** All that is stored, as one text: search it for what must never be in a store. */
  dump: () => string;
}

const WRONG_TYPE = "WRONGTYPE Operation against a key holding the wrong kind of value";

export function createFakeUpstash(options: FakeUpstashOptions = {}): FakeUpstash {
  const now = options.now ?? Date.now;
  const url = "https://fake.upstash.test";
  const token = ["fake", "upstash", "token"].join("-");
  const entries = new Map<string, { value: Value; expiresAt: number | null }>();
  const commands: string[][] = [];

  const live = (key: string) => {
    const entry = entries.get(key);
    if (entry !== undefined && entry.expiresAt !== null && entry.expiresAt <= now()) {
      entries.delete(key);
      return undefined;
    }
    return entry;
  };
  const text = (key: string): string | null => {
    const value = live(key)?.value ?? null;
    if (value instanceof Map) throw new Error(WRONG_TYPE);
    return value;
  };
  const hash = (key: string): Map<string, string> | null => {
    const value = live(key)?.value ?? null;
    if (typeof value === "string") throw new Error(WRONG_TYPE);
    return value;
  };

  const run = (command: unknown[]): Reply => {
    const [name, key, ...args] = command.map(String);
    commands.push([name.toUpperCase(), key, ...args]);
    switch (name.toUpperCase()) {
      case "GET":
        return text(key);
      case "GETDEL": {
        const value = text(key);
        entries.delete(key);
        return value;
      }
      case "SET": {
        const [value, ...flags] = args;
        const words = flags.map((flag) => flag.toUpperCase());
        const ex = words.indexOf("EX");
        if (words.includes("NX") && live(key) !== undefined) return null;
        entries.set(key, { value, expiresAt: ex === -1 ? null : now() + Number(words[ex + 1]) * 1000 });
        return "OK";
      }
      case "INCR": {
        const next = Number(text(key) ?? "0") + 1;
        if (!Number.isSafeInteger(next)) throw new Error("ERR value is not an integer or out of range");
        entries.set(key, { value: String(next), expiresAt: live(key)?.expiresAt ?? null });
        return next;
      }
      case "EXPIRE": {
        const entry = live(key);
        if (entry === undefined) return 0;
        entry.expiresAt = now() + Number(args[0]) * 1000;
        return 1;
      }
      case "DEL": {
        const existed = live(key) !== undefined;
        entries.delete(key);
        return existed ? 1 : 0;
      }
      case "HSET": {
        const fields = hash(key) ?? new Map<string, string>();
        let added = 0;
        for (let i = 0; i + 1 < args.length; i += 2) {
          if (!fields.has(args[i])) added += 1;
          fields.set(args[i], args[i + 1]);
        }
        entries.set(key, { value: fields, expiresAt: live(key)?.expiresAt ?? null });
        return added;
      }
      case "HGET":
        return hash(key)?.get(args[0]) ?? null;
      case "HGETALL":
        return [...(hash(key) ?? [])].flat();
      case "HDEL": {
        const fields = hash(key);
        const removed = args.filter((field) => fields?.delete(field)).length;
        if (fields?.size === 0) entries.delete(key);
        return removed;
      }
      default:
        throw new Error(`ERR unknown command '${name}'`);
    }
  };

  /** The SDK may ask for texts as base64, all but the word OK. */
  const encode = (reply: Reply): Reply => {
    if (Array.isArray(reply)) return reply.map(encode);
    if (typeof reply !== "string" || reply === "OK") return reply;
    return btoa(String.fromCharCode(...new TextEncoder().encode(reply)));
  };

  const answer = (command: unknown[], base64: boolean): { result: Reply } | { error: string } => {
    try {
      const result = run(command);
      return { result: base64 ? encode(result) : result };
    } catch (error) {
      return { error: error instanceof Error ? error.message : "ERR" };
    }
  };

  return {
    url,
    token,
    commands,
    keys: () => [...entries.keys()].filter((key) => live(key) !== undefined),
    ttl: (key) => {
      const expiresAt = live(key)?.expiresAt ?? null;
      return expiresAt === null ? null : (expiresAt - now()) / 1000;
    },
    dump: () =>
      JSON.stringify([...entries].map(([key, { value }]) => [key, typeof value === "string" ? value : [...value]])),
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const { origin, pathname } = new URL(request.url);
      if (origin !== url) throw new Error(`Unexpected request to ${origin}`);
      if (request.headers.get("authorization") !== `Bearer ${token}`) {
        return Response.json({ error: "WRONGPASS invalid or missing auth token" }, { status: 401 });
      }
      const base64 = request.headers.get("upstash-encoding") === "base64";
      const body = (await request.json()) as unknown[];
      if (pathname === "/pipeline" || pathname === "/multi-exec") {
        return Response.json((body as unknown[][]).map((command) => answer(command, base64)));
      }
      const reply = answer(body, base64);
      return Response.json(reply, { status: "error" in reply ? 400 : 200 });
    },
  };
}
