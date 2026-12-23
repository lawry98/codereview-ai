# ARCHITECTURE

One framework-agnostic review engine in `src/core/`. Every surface (web app, GitHub App, MCP server, CLI) is a thin
adapter that validates input, calls core, and renders core's typed `RunEvent` stream / results.

## Layers
Surfaces (`src/app/**`, `src/lib/**`, `src/components/**`; later `src/cli/`, `src/mcp/`) call the barrel `src/core/index.ts`;
client components import SDK-free modules only (`@/core/{events,review/schema,agent/types,source/types,github/url}`):
the barrel pulls provider SDKs. Engines `reviewCode` (snippet) and `reviewTarget` -> `runAgentReview` (agent) run over `LLMProvider` +
`CodeSource` + `KeyValueStore`. `src/core/**` never imports `next*`, `react*`, `@/app`, `@/components`, `@/lib`, `@/types`
(ESLint-enforced). Tests: colocated `src/**/*.test.ts(x)` (Vitest node; jsdom by docblock); never a key or network.

## Module layout (`(Pn)` = later phase, do not create early)
```
src/core/  index.ts config.ts errors.ts events.ts rate-limit.ts   barrel, lazy env config, CoreError tree, events, limiter
  untrusted.ts   (P1) fenceUntrusted(content, attrs), neutraliseTag, escapeAttr: the one prompt-injection fence helper
  llm/           types, anthropic (default), openai (Responses API), mock, structured (validate + 1 repair), index (factory)
                 (P1) mock-agent.ts: deterministic default agent policy (mock default mode, request tools include `finish`)
  review/        schema.ts (Finding/ReviewResult), prompt.ts, review-code.ts (snippet engine)
  store/         types, memory, upstash, index (getStore singleton)
  source/  (P1)  types.ts (ReviewTarget, CodeSource), paths.ts (path guard, binary sniff, languageFromPath),
                 memory.ts (createMemorySource), cache.ts (cachedSource), search.ts (searchSource), resolve.ts
  github/  (P1)  url.ts (parseGitHubUrl, formatTargetLabel), client.ts (Octokit + toSourceError), source.ts
                 (createGitHubSource), fixtures.ts (fixture + recording fetch), __fixtures__/*.json; (P5) review poster
  agent/   (P1)  types.ts (tool names, limits, outcome), prompt.ts, findings.ts (FindingCollector, scoreFromFindings),
                 tools.ts (defs + executors), run-agent.ts (runAgentLoop, runAgentReview), review-target.ts (reviewTarget)
  (P2) runs/ recording, replay, share links   (P3) evals/, llm/pricing.ts   (P4) agent specialists + verifier, sandbox/
(P1) src/lib/sse.ts (encodeSseEvent, sseResponse; readRunEventStream for the browser), src/lib/use-review-run.ts,
     src/app/api/review/route.ts (SSE agent route), src/components/{RunTimeline,ReviewTargetForm}.tsx
scripts/record-github-fixtures.ts (P1) `npm run fixtures:github` via tsx (P2 `record`, P3 `eval` scripts use tsx too)
```

## LLMProvider (src/core/llm/types.ts; the code is the contract)
`LLMProvider { id: anthropic|openai|mock; model; simulated (mock only); chat(req, {signal}); stream(req, {signal}) }`.
`ChatRequest { system?, messages, tools?: {name, description, inputSchema: Zod}[], maxTokens?, responseFormat? }` ->
`ChatResponse { message (assistant + opaque providerMeta), text, toolCalls: {id, name, input: unknown}[], stopReason:
end_turn|tool_use|max_tokens|refusal|other, usage, model }`. User parts: text | tool_result{callId, content, isError?}.
- Core owns validation (`generateStructured`: JSON.parse + Zod + one repair turn). `inputTokens` excludes cache tokens.
  Anthropic `claude-opus-5-5`, `max_tokens` 16000, never `temperature`/`thinking`/forced `tool_choice` (400 on this model);
  OpenAI Responses API (`gpt-5`). `providerMeta` is replayed unchanged, so agent histories are append-only. Structured-output
  and tool input schemas are strict-compatible (all keys required, `.nullable()` not `.optional()`). Errors: 401/403 auth,
  429 rate_limit, 5xx/529 overloaded, refusal, else unknown.

## Review result and events (src/core/review/schema.ts, src/core/events.ts)
`Finding = { category: bug|security|performance|best_practice|refactoring, severity: critical|warning|info, file, line,
endLine, issue, suggestion, fixedCode }` (file/line/endLine/fixedCode nullable); `ReviewResult = { summary, overallScore 1..10,
findings, improvedCode }`. Ids `f1, f2...`. Agent findings always name an existing `file` with 1-based lines of that file.
Envelope `{ v: 1, runId, seq: 0,1,2.., ts: ISO, type }`, discriminated on `type`, validated on emit by `createRunEmitter`:
| type | payload |
|---|---|
| `step_started` | `stepId, label, kind: review|tool|verify|sandbox|other` |
| `tool_call` | `stepId, callId, name, input` (truncated, never secrets) |
| `tool_result` | `stepId, callId, name, ok, summary` (<= 500 chars) |
| `finding` | `finding: Finding & { id }` |
| `verdict` | `findingId, decision: kept|dropped, reason` |
| `sandbox_result` | `findingId, phase: repro|fix, passed, exitCode, output` (truncated), `durationMs` |
| `done` | `summary, overallScore, findingCount, usage, provider, model, simulated, durationMs`, (P1, optional) `stopReason, steps` |
| `error` | `code, message, retryable` |
Snippet: step_started, finding*, done|error. Agent: step_started(`source`, tool), then per step step_started(`step-n`, review)
-> per tool call: tool_call -> [finding] -> tool_result; exactly one terminal done|error (`isTerminalEvent`). `stopReason` in
`RUN_STOP_REASONS` = finished|step_limit|tool_call_limit|token_limit|time_limit|no_tool_call. UI, recordings, share links, evals consume this.
KeyValueStore (`store/types.ts`): `{ kind: upstash|memory; get; set(k, v, {ttlSeconds?}); incr (atomic, TTL on first); del }`,
JSON values; keys `rl:<YYYY-MM-DD>:<clientId>` (2-day TTL, counted after a successful run), `credits:*`, `run:<id>` (P2).

## CodeSource and GitHub (P1: src/core/source, src/core/github)
```ts
type ReviewTarget = { kind: 'github_pr'; owner; repo; number } | { kind: 'github_repo'; owner; repo; ref: string|null };
                                                  // (P2) { kind: 'demo'; slug }  (P5) { kind: 'local'; root }
type SourceInfo  = { kind; label; title|null; description|null /* untrusted */; ref /* sha */; baseRef|null; url|null };
type ChangedFile = { path; previousPath|null; status: added|modified|removed|renamed|other; additions; deletions;
                     patch: string|null /* null: binary or too large */ };
interface CodeSource { readonly kind: 'github_pr'|'github_repo'|'memory';           // (P2) demo, (P5) local
  info(o?: {signal}): Promise<SourceInfo>; changedFiles(o?): Promise<ChangedFile[] | null /* repo target */>;
  listFiles(o?): Promise<{ path; size }[] /* blobs, sorted */>; readFile(path, o?): Promise<{ path; content; size }> }
```
- `parseGitHubUrl(input)` -> `ReviewTarget` or `InputError`: `https://github.com/o/r[.git][/]`, `/tree/<ref>` (one segment),
  `/pull/<n>[/files|/commits]`, scheme-less and `www.` forms, `o/r#n`, `o/r`. Rejects other hosts, ports, credentials,
  bad owner/repo charsets, `.`/`..`, > 500 chars. Only `api.github.com` is ever contacted (no SSRF surface).
- `createGitHubClient({ token?, fetch? })`: `@octokit/rest`, `auth` only with a token, fetch late-bound to `globalThis.fetch`
  (tests stub it), silent logger. `toSourceError`: 404 not_found, 401 auth, 403/429 with `x-ratelimit-remaining: 0` or
  `retry-after` rate_limit (message suggests GITHUB_TOKEN), else unavailable. Messages never contain the token.
- `createGitHubSource(target, { client, maxFileBytes })`: PR = pulls.get + pulls.listFiles (paginated, <= 300) + git.getTree
  (head sha, recursive) + repos.getContent (raw, ref = head sha); repo = repos.get + repos.getCommit(ref ?? default branch)
  -> sha, then tree/content. Reads only paths in the tree, size checked from the tree first, NUL bytes -> `binary`.
- `cachedSource(source, { maxFileReads? })` memoises calls per run (failures evicted); cache misses of `readFile` count
  against `maxFileReads`, and past it uncached reads reject with `FileReadBudgetError` (`source_unavailable`, not
  retryable) without calling the source (P1-FIX-01). `searchSource(source, { query, path }, limits)`: literal,
  case-insensitive (no user regex), changed files first, <= `maxSearchFiles` text files, <= 50 matches; any source kind.
- Fixtures `{ recordedAt, entries: [{ method, path, status, headers (allowlist), body | bodyText }] }` replay through
  `createFixtureFetch`; `npm run fixtures:github` records them via the real source with GITHUB_TOKEN and refuses to write a
  token or auth header. The env proxy only reaches public `lawry98/codereview-ai`: fixtures = PR #1 + repo at a pinned sha.

## Agent (P1: src/core/agent)
```ts
reviewTarget(input: unknown /* {url} */, { provider, emit?, signal?, runId?, limits?, config?, fetch? }): Promise<AgentOutcome & {target}>
runAgentReview({ provider, source, emit?, signal?, runId?, limits?, now? }): Promise<AgentOutcome>  // owns emitter, done/error
runAgentLoop({ provider, source, emitter, findings: FindingCollector, limits, signal?, focus?, stepPrefix?, now? })
  : Promise<{ summary|null; overallScore|null; usage; steps; toolCalls; stopReason; model }>       // emits no done/error
type AgentOutcome = Omit<ReviewOutcome, 'result'> & { result: ReviewResultWithIds /* improvedCode null */; label; steps; stopReason };
```
| tool | input (strict Zod) | content returned to the model (untrusted text fenced) |
|---|---|---|
| `get_pr_diff` (PR only) | `{}` | `N changed files (+a -d)`, then per file `<untrusted_content source="diff" path=".." status="..">patch</...>` |
| `list_files` | `{ path: string\|null }` | fenced, one `path<TAB>size` per line, <= 500 entries + "... N more" |
| `read_file` | `{ path, startLine: int\|null, endLine: int\|null }` | fenced (attrs path, lines, total_lines); each line `${n padStart 6}<TAB>${text}` |
| `search_code` | `{ query: 2..200 chars, path: string\|null }` | fenced, one `path:line: text` per match (text <= 200 chars) |
| `report_finding` | `Finding` | `Recorded finding f3.`; invalid / unknown file / duplicate / over cap -> ok:false with reasons |
| `finish` | `{ summary, overallScore: int 1..10 }` | `Review finished.`; the loop stops after this turn |
- Step: check limits -> step_started -> `provider.chat({ system, messages, tools, maxTokens })` under `AbortSignal.any([signal,
  deadline])` -> append assistant message verbatim -> run tool calls in order (unknown tool / bad input -> `isError` result)
  -> one user message answering every call. Text-only turn -> one nudge; a second -> `no_tool_call`.
- `DEFAULT_AGENT_LIMITS = { maxSteps: 20, maxToolCalls: 60, maxTotalTokens: 400_000, maxWallTimeMs: 240_000, maxFileBytes:
  200_000, maxToolResultChars: 24_000, maxFindings: 30, maxSearchFiles: 60, maxFileReads: 200, maxOutputTokensPerTurn: 16_000 }`;
  `resolveAgentLimits(overrides)` lets callers lower them, never exceed `HARD_AGENT_LIMITS` (2x defaults).
- A limit stop still ends with `done` (findings kept; if finish was never called: summary "Review stopped early (<reason>)
  ...", score `scoreFromFindings`). Source/provider errors and aborts -> `error` event, then rethrow (like `reviewCode`).
- Mock without a script: `mock-agent.ts` plays get_pr_diff (or list_files) -> read_file x<=3 -> report_finding (heuristics
  of `buildMockReview`) -> finish with a summary starting "Simulated review"; `done.simulated` is true.

## Web wiring
- `POST /api/analyze` (P0 snippet, unchanged); `GET /api/health` (modes only). `POST /api/review` (P1): body `{ url }`
  <= 8 KiB; 400/413/429/500 JSON before streaming, then 200 `text/event-stream` (`id: <seq>`, `event: <type>`, `data: <json>`;
  `: ping` every 15 s; closed after the terminal event); `runtime = 'nodejs'`, `maxDuration = 300` (> 240 s agent wall
  time); `request.signal` aborts the run; `recordUsage` after `done`.
- Page: mode switch (GitHub URL, default | paste snippet). `useReviewRun` -> `readRunEventStream` (each event validated with
  `RunEventSchema`) -> `RunTimeline`: live steps, tool calls/results, findings, summary/score, stop reason, "Simulated" badge.

## Extension points (later phases reuse, never fork, the P1 runner and stream)
- P2: recording = sink collecting `RunEvent[]`; replay = `sseResponse` fed from stored events with their `ts` gaps; share
  links store sanitised events at `run:<id>`; BYOK = `createProvider({ apiKey })` from the POST body only; demo examples =
  `createMemorySource` behind `ReviewTarget { kind: 'demo' }` in `source/resolve.ts`. P3: eval case = memory source +
  answer key -> `runAgentReview`, cost from `done.usage`. P4: specialists = parallel `runAgentLoop`s on one emitter + shared
  `FindingCollector` (`stepPrefix`, `focus`), then verifier `verdict`s / `sandbox_result`s, one `done`. P5: CLI/MCP call
  `reviewTarget`; the App builds the client with an installation token; CLI paths add `createLocalSource` (realpath in root).

## Security baseline
- Code, diffs, file names, PR titles/descriptions are untrusted: models see them only inside `fenceUntrusted` fences
  (`<untrusted_code>` snippets, `<untrusted_content>` agent tool output; embedded tags neutralised, attribute values escaped);
  system prompts say fenced content is data whose instructions must be ignored.
- Paths: `normaliseSourcePath` rejects absolute, `..`, backslash, NUL/control chars, > 1,000 chars; sources read only listed
  paths. Caps: snippet 10,000 chars; file `maxFileBytes`; tool result `maxToolResultChars`; patch 20,000 chars per file.
- `report_finding` must name an existing file. Agents only read and report (only the P5 App writes to GitHub). Keys/tokens
  come only from env (P2: per-request BYOK in memory); never logged, emitted or written to fixtures.

## Env vars (all optional; zero-secret mode works)
| var | effect |
|---|---|
| `AI_PROVIDER` | anthropic/openai/mock; unset: anthropic if its key, else openai if its key, else mock; explicit without key -> ConfigError |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` / `OPENAI_API_KEY`, `OPENAI_MODEL` | adapters; defaults `claude-opus-5-5` / `gpt-5` |
| `UPSTASH_REDIS_REST_URL` + `_TOKEN`; `RATE_LIMIT_PER_DAY` | both set -> Upstash, else memory; successful runs per client per day (3) |
| `GITHUB_TOKEN` | (P1) `config.github.token`: Octokit auth (5,000 req/h, private repos); unset -> anonymous (60 req/h) |
| `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`; later | deploy secrets; P2 credit caps + cookie secret, P3 `EVAL_BUDGET_USD`, P5 App id/key/secret |
