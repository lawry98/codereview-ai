# ARCHITECTURE

One framework-agnostic review engine in `src/core/`. Every surface (web app, GitHub App, MCP server, CLI) is a thin
adapter that validates input, calls core, and renders core's typed `RunEvent` stream / results.

## Layers
Surfaces (`src/app/**`, `src/lib/**`, `src/components/**`; later `src/cli/`, `src/mcp/`) call the barrel `src/core/index.ts`
(server only: it pulls provider SDKs, Octokit and the demo catalog). Client code imports only SDK-free modules:
`@/core/{events,review/schema,agent/types,source/types,github/url,byok,runs/recording,runs/replay,demo/schema}` and
`@/lib/run-protocol`. `src/core/**` never imports `next*`, `react*`, `@/app`, `@/components`, `@/lib`, `@/types` (ESLint).
Tests: colocated `src/**/*.test.ts(x)` (Vitest node; jsdom by docblock); never a key or network.

## Module layout (`(Pn)` = later phase, do not create early)
```
src/core/ index config errors events rate-limit(client id) untrusted(fenceUntrusted)   (P2) credits.ts byok.ts
  llm/     types, anthropic (default), openai (Responses API), mock + mock-agent (deterministic policy), structured, index
  review/  schema (Finding/ReviewResult), prompt, review-code (snippet engine)     store/  types, memory, upstash, index
  source/  types (ReviewTarget, CodeSource), paths (guard), memory, cache (cachedSource), search, resolve (target->source)
  github/  url, client (Octokit + toSourceError), source, fixtures, __fixtures__/*.json; (P5) review poster
  agent/   types (limits, outcome), prompt, findings, tools, run-agent (runAgentLoop/runAgentReview), review-target
  demo/    (P2) schema (SDK-free), build (jsdiff), fs (Node-only; scripts+tests), catalog (+ .generated.json), source
  runs/    (P2) recording (RunRecording + recorder), sanitize (redaction), replay (pacing), share (KV runs), record
  (P3) evals/, llm/pricing.ts   (P4) agent specialists + verifier, sandbox/   (P5) source/local.ts
src/lib/   sse, use-review-run, categories; (P2) run-protocol (client-safe names/types), run-guard (server: body/BYOK/credits)
src/app/   api/{analyze,health,review}; (P2) api/credits, api/demo/examples, api/runs/[id], r/[id] (share page)
src/components/ RunTimeline, ReviewTargetForm, ...; (P2) DemoExamples, ByokPanel, CreditsNotice, RunReplay, ShareLinkButton
demo/ (P2) examples/<slug>/, recordings/<slug>.json   scripts/ (tsx) record-github-fixtures, build-demo-catalog, record-demo-runs
```

## LLMProvider (src/core/llm/types.ts; the code is the contract)
`LLMProvider { id: anthropic|openai|mock; model; simulated (mock only); chat(req, {signal}); stream(req, {signal}) }`;
`ChatRequest { system?, messages, tools?: {name, description, inputSchema: Zod}[], maxTokens?, responseFormat? }` ->
`ChatResponse { message (+ opaque providerMeta, replayed verbatim), text, toolCalls, stopReason, usage, model }`. Core
validates (`generateStructured`: Zod + one repair). Anthropic `claude-opus-5-5` (max_tokens 16000; never `temperature`/
`thinking`/forced `tool_choice`), OpenAI Responses `gpt-5`; strict-compatible schemas (`.nullable()`). `createProvider({
provider?, apiKey?, model?, config? })`: `apiKey` overrides the env key for that instance only (BYOK); refused for mock.

## Review result and events (src/core/review/schema.ts, src/core/events.ts)
`Finding = { category: bug|security|performance|best_practice|refactoring, severity: critical|warning|info, file, line,
endLine, issue, suggestion, fixedCode }` (file/line/endLine/fixedCode nullable); `ReviewResult = { summary, overallScore 1..10,
findings, improvedCode }`. Ids `f1, f2...`. Agent findings always name an existing `file` with 1-based lines of that file.
Envelope `{ v: 1, runId, seq: 0,1,2.., ts: ISO, type }`, discriminated on `type`, validated on emit by `createRunEmitter`:
`step_started {stepId, label, kind: review|tool|verify|sandbox|other}` · `tool_call {stepId, callId, name, input (truncated,
never secrets)}` · `tool_result {stepId, callId, name, ok, summary <= 500}` · `finding {finding: Finding & {id}}` · `verdict
{findingId, decision: kept|dropped, reason}` · `sandbox_result {findingId, phase: repro|fix, passed, exitCode, output
(truncated), durationMs}` · `done {summary, overallScore, findingCount, usage, provider, model, simulated, durationMs,
stopReason?, steps?}` · `error {code, message, retryable}`.
Agent: step_started(`source`), per step step_started(`step-n`) -> per call tool_call -> [finding] -> tool_result; exactly
one terminal done|error (`isTerminalEvent`). UI, recordings, share links, evals consume this stream; no other run format.
KeyValueStore (`store/types.ts`): `{ kind: upstash|memory; get; set(k, v, {ttlSeconds?}); incr (atomic, TTL on first); del }`,
JSON values. Keys: `credits:{v|ip|g}:<YYYY-MM-DD>:..` (P2, 2-day TTL), `run:<shareId>` (P2, share TTL).

## CodeSource and GitHub (src/core/source, src/core/github)
```ts
type ReviewTarget = { kind: 'github_pr'; owner; repo; number } | { kind: 'github_repo'; owner; repo; ref: string|null }
                  | { kind: 'demo'; slug } /* P2 */;       // GitHubTarget = the first two; (P5) { kind: 'local'; root }
type SourceInfo  = { kind; label; title|null; description|null /* untrusted */; ref; baseRef|null; url|null };
type ChangedFile = { path; previousPath|null; status: added|modified|removed|renamed|other; additions; deletions;
                     patch: string|null /* GitHub-style hunks only; null = binary/too large */ };
interface CodeSource { readonly kind: 'github_pr'|'github_repo'|'memory'|'demo';   // every method takes { signal? }
  info(); changedFiles(): ChangedFile[] | null /* no diff */; listFiles(): { path; size }[]; readFile(path): { path; content; size } }
```
- `parseGitHubUrl(input) -> GitHubTarget | InputError` (github.com only; PR, repo, `/tree/<ref>`, shorthands); only
  `api.github.com` is contacted; `toSourceError` never leaks the token. `formatTargetLabel` -> `o/r#12` | `o/r` | `o/r@ref` |
  `demo/<slug>`. Sources read only listed paths, size-checked first, NUL -> `binary`. `createMemorySource({ info, files,
  changedFiles?, kind? })` serves tests, demos, evals; `cachedSource` (per-run memo + `maxFileReads`), `searchSource`.

## Agent (src/core/agent)
```ts
reviewTarget(input: unknown /* {url} | {demo} */, { provider, emit?, signal?, runId?, limits?, config?, fetch? })
  : Promise<AgentOutcome & { target }>      // parseReviewTargetInput -> createSourceForTarget -> runAgentReview
runAgentReview({ provider, source, emit?, signal?, runId?, limits?, label?, now? }): Promise<AgentOutcome> // owns done/error
runAgentLoop({ provider, source, emitter, findings, limits, signal?, focus?, stepPrefix?, now? })    // emits no done/error
```
Tools: `get_pr_diff` (only when the source has a diff), `list_files`, `read_file`, `search_code`, `report_finding`, `finish`
(strict Zod inputs, fenced output). Limits (`DEFAULT_AGENT_LIMITS`, capped at 2x): 20 steps, 60 calls, 400k tokens, 240 s,
200 KB files, 200 reads; a limit stop still ends with `done`; errors/aborts -> `error` then rethrow. The Mock's default
policy plays diff|list -> read x<=3 -> report (heuristics) -> finish ("Simulated review ...").

## Demo, recordings, credits, BYOK, share links (P2)
- **Examples** `demo/examples/<slug>/`: `example.json` `{ slug, title, summary, languages: LanguageId[], pr: { title,
  description } /* realistic, no hints */, deleted: string[] }`; `answer-key.json` `{ bugs: [{ id: b1.., file, startLine,
  endLine, category: FindingCategory, severity, title, explanation, evidence }] }` (1-based lines of the head file;
  `evidence` = exact substring within them; each range overlaps a line the PR adds); `base/**` full base tree; `head/**`
  only files the PR adds or modifies (full content, overlaid on base); `pr.diff` generated. Slug `^[a-z0-9]+(-[a-z0-9]+)*$`
  <= 64. Six examples: TS, Python, Go, JS, TSX, Java; security, bug, performance, best_practice.
- **Catalog**: `buildDemoExample({ meta, answerKey, baseFiles, headFiles })` (pure; jsdiff, 3 context lines) -> head tree,
  `ChangedFile[]`, `diff`, validated key: the one builder (P3 eval cases reuse it; clean cases = `bugs: []`). `npm run
  demo:catalog` writes each `pr.diff` and `src/core/demo/catalog.generated.json` `{ v: 1, examples, recordings }` (committed,
  imported, bundled: no runtime fs; drift-tested). `listDemoExamples()`, `getDemoExample(slug)`, `getBundledRecording(id)`.
- **Demo target**: `{ demo: slug }` -> `createDemoSource(slug)` = memory source (`kind: 'demo'`, PR title/description, head
  tree, changedFiles): reviewed exactly like a PR. Answer keys never reach a model, a listing, an event or a recording.
  The slug names the planted bug, so nothing model-facing contains it: `info.label` = the PR title, refs `demo:head` /
  `demo:base`; only events and outcomes use the display label `demo/<slug>` (P2-T04-01).
- **RunRecording** (`runs/recording.ts`): `{ v: 1, id, createdAt, expiresAt|null, target|null, label, provider, model,
  simulated, events: RunEvent[] 1..2000 }`; refined: one runId, seq 0..n-1, exactly one terminal event and it is last,
  `simulated/provider/model` equal `done`'s; <= 512 KiB; `createRunRecorder()`. `npm run record [--slug s] [--live]` writes
  `demo/recordings/<slug>.json` (id `demo-<slug>`) via `recordRun` (`runs/record.ts`); without `--live` the Mock records
  (`simulated: true`, shown "Simulated"); `--live` is capped by `--max-tokens` (default 600k, all runs).
- **Sanitize**: `redactSecrets(value, secrets)` deep-replaces exact secrets (>= 8 chars: BYOK key + `secretValues(config)`)
  and key-shaped patterns (sk-ant-, sk-, gh?_, github_pat_, AKIA, xox?-, Bearer, PEM) with `[REDACTED]`; `createRedactingSink`,
  `sanitizeRecording`: every stored or shared run passes through it.
- **Replay** (`runs/replay.ts`): `replayDelays(events, pacing)` from `ts` gaps (speed 0.5..8, gaps clamped 250..2500 ms,
  total <= 60 s); `replayEvents` async iterable. The browser paces replays of `GET /api/runs/<id>` JSON: no key, no credits.
- **Share links** (`runs/share.ts`): `/api/review` saves every non-aborted run on its terminal event, sanitized, at
  `run:<id>` (TTL `SHARE_TTL_DAYS`, 24 h cap on the memory store); id = 16 random bytes base64url (22 chars), sent up front
  in `X-Share-Id`; clients never upload runs. `getRun(id, { store })`: `demo-<slug>` -> bundled recording, share-id shape
  -> `loadRun` (schema-checked), else null. `/r/<id>` (noindex) server-renders the summary and replays the run.
- **Demo credits** (`credits.ts`): one budget for runs on the server's key (`/api/review`, `/api/analyze`): per visitor
  `RATE_LIMIT_PER_DAY` (3) on signed cookie `cr_vid` (`<id>.<HMAC-SHA256>`, HttpOnly, SameSite=Lax), per IP 3x (IP
  HMAC-hashed), global `DEMO_DAILY_LIMIT` (30) per UTC day. `consumeCredit`: read all (deny, no writes) -> incr all -> deny
  if one passed its cap; consumed at run start, no refunds; replays/BYOK never consume. `DEMO_SIGNING_SECRET` (>= 32
  chars) else a random per-process secret (`ephemeral`; IP + global caps still hold).
- **BYOK** (`byok.ts`): body `byok: { provider: anthropic|openai, apiKey }` (20..512 printable chars; messages never echo
  it) -> `createProvider({ provider, apiKey, config })` for that request only; skips credits; never logged, stored,
  emitted or shared (redacting sink + sanitize; tests grep stream, logs, store). The browser holds it in React state only.
- **Web glue**: `src/lib/run-guard.ts` (`readJsonBody`: JSON content type (415) + size cap; `splitByok`; `resolveVisitor`;
  `guardRunAccess` -> 429 `{ error, code: 'credits_exhausted', scope, resetAt, byokAccepted }`, `X-Demo-Credits-*` headers);
  `sseResponse({ headers })`; `GET /api/credits` (status, never consumes); names in `src/lib/run-protocol.ts`.

## Web wiring
- `POST /api/review`: `{ url } | { demo }` + optional `byok`, <= 8 KiB; 400/413/415/429/500 JSON before streaming, then
  `text/event-stream` (`id: <seq>`, `event: <type>`, `data: <json>`, `: ping` 15 s, closed after the terminal event); Node
  runtime, `maxDuration = 300`, `request.signal` aborts. `POST /api/analyze` (snippet; credits + BYOK); `GET /api/health`.
- Home: "Try an example" (default gallery: "Watch recorded run" / "Run live") | GitHub URL | paste snippet; BYOK panel,
  credits notice, share button. `useReviewRun` (validated SSE or paced replay) -> `RunTimeline` (incl. "Simulated" badge).

## Extension points (later phases reuse, never fork, the runner, the stream and the P2 formats)
- P3: eval case = demo example format (`buildDemoExample`; reuse the six via `getDemoExample`) or memory source + answer
  key -> `runAgentReview`; match findings to answer-key bugs (file, startLine..endLine, category); cost from `done.usage`;
  transcripts may be stored as `RunRecording`s. P4: specialists = parallel `runAgentLoop`s on one
  emitter + shared `FindingCollector` (`stepPrefix`, `focus`), then `verdict`s / `sandbox_result`s, one `done`.
  P5: CLI/MCP call `reviewTarget`; MCP `get_run` = `getRun`; the App builds the client with an installation token; CLI
  paths add `createLocalSource` (realpath in root). P6: GIF = Playwright on `/r/demo-<slug>?speed=2` (bundled recording).

## Security baseline
- Code, diffs, file names, PR titles/descriptions reach models only inside `fenceUntrusted` fences (tags neutralised);
  prompts say fenced instructions are data. `normaliseSourcePath` rejects absolute, `..`, backslash, control chars, > 1,000
  chars. Caps: snippet 10,000 chars; file `maxFileBytes`; tool result `maxToolResultChars`; patch 20,000 chars per file.
- Agents only read and report (only the P5 App writes to GitHub). Keys/tokens come only from env or the per-request BYOK
  body; never logged, emitted, stored or written to fixtures/recordings. Share ids are 128-bit random; stored runs are
  sanitized; anyone with a link can view that run (private-repo runs included: documented). Cookies are HMAC-signed.

## Env vars (all optional; zero-secret mode works)
| var | effect |
|---|---|
| `AI_PROVIDER` | anthropic/openai/mock; unset: anthropic if its key, else openai if its key, else mock; explicit without key -> ConfigError |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` / `OPENAI_API_KEY`, `OPENAI_MODEL` | adapters; defaults `claude-opus-5-5` / `gpt-5` |
| `UPSTASH_REDIS_REST_URL` + `_TOKEN` | both set -> Upstash, else memory (per instance: credits and share links not shared) |
| `RATE_LIMIT_PER_DAY` | (P2) free live runs per visitor per UTC day (3); per IP 3x |
| `DEMO_DAILY_LIMIT`, `DEMO_SIGNING_SECRET`, `SHARE_TTL_DAYS` | (P2) global daily runs (30); cookie HMAC secret (>= 32 chars, else ephemeral); share TTL (30, 1..365) |
| `GITHUB_TOKEN` | Octokit auth (5,000 req/h, private repos); unset -> anonymous (60 req/h) |
| `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`; later | deploy secrets; P3 `EVAL_BUDGET_USD`, P5 App id/key/secret |
