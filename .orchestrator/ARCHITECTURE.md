# ARCHITECTURE

One framework-agnostic review engine in `src/core/`. Every surface (web app, GitHub App, MCP server,
CLI) is a thin adapter that validates input, calls core, and renders core's typed events/results.

## Layers
Surfaces (`src/app/**` now; later `src/cli/`, `src/mcp/`, `src/app/api/github/webhook`) call only the public API in
`src/core/index.ts`. Core = review engine -> `LLMProvider` + `KeyValueStore` + `RunEvent` stream (later agent loop,
tools, `Sandbox`). `src/app`, `src/components`, `src/types` may import `@/core/*`; `src/core/**` must not import
`next`, `next/*`, `react`, `react-dom`, `@/app/*`, `@/components/*`, `@/lib/*`, `@/types*` (ESLint
`no-restricted-imports` scoped to `src/core/**` enforces it).

## Module layout (Phase 0 creates the unmarked files; `(Pn)` = later phase, do not create early)
```
src/core/
  index.ts            public API barrel: reviewCode, createProvider, getStore, rate limit, schemas, types
  config.ts           getConfig(env = process.env): Zod-parsed, lazy (never at module load)
  errors.ts           CoreError base + ConfigError, InputError, ProviderError{kind}, OutputValidationError
  events.ts           RunEvent Zod schemas + createRunEmitter(runId, sink)
  rate-limit.ts       checkRateLimit / recordUsage on a KeyValueStore; getClientIdentifier(Headers)
  llm/
    types.ts          LLMProvider, Message, ToolDef, ToolCall, ChatRequest, ChatResponse, StreamEvent, TokenUsage
    anthropic.ts      Anthropic adapter (default; model claude-opus-5-5)
    openai.ts         OpenAI adapter (Responses API)
    mock.ts           deterministic Mock provider (scripted queue for tests; heuristic default; simulated=true)
    structured.ts     generateStructured(provider, schema, req): parse + Zod validate + 1 repair retry
    index.ts          createProvider(opts?) factory (AI_PROVIDER, optional per-request apiKey for BYOK in P2)
    pricing.ts        (P3) one price table -> cost per run
  review/
    schema.ts         LANGUAGE_IDS, MAX_CODE_LENGTH, ReviewInputSchema, FindingSchema, ReviewResultSchema
    prompt.ts         system prompt + user prompt with untrusted-code fencing
    review-code.ts    reviewCode(input, { provider, emit, signal }) -> ReviewOutcome
  store/
    types.ts          KeyValueStore
    memory.ts         in-memory adapter with TTL (fallback)
    upstash.ts        @upstash/redis REST adapter
    index.ts          getStore(): Upstash if both UPSTASH_* set, else memory (process singleton)
  agent/              (P1) loop, tools (get_pr_diff, list_files, read_file, search_code, report_finding, finish), limits
  github/             (P1) Octokit client, PR/repo URL parsing, fixtures; (P5) review poster for the App
  runs/               (P2) recording, replay, share-link storage (uses KeyValueStore)
  sandbox/            (P4) Sandbox interface + docker / vercel adapters
  evals/              (P3) harness, matching rule, metrics
```
Tests: colocated `src/**/*.test.ts` (Vitest, node env); component tests `*.test.tsx` use a
`// @vitest-environment jsdom` docblock + Testing Library. Tests never need a key or network.

## LLMProvider (src/core/llm/types.ts)
```ts
type TokenUsage = { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number };
type ToolDef   = { name: string; description: string; inputSchema: z.ZodType };     // adapters: z.toJSONSchema
type ToolCall  = { id: string; name: string; input: unknown };                      // input validated by caller
type UserPart      = { type: 'text'; text: string } | { type: 'tool_result'; callId: string; content: string; isError?: boolean };
type AssistantPart = { type: 'text'; text: string } | { type: 'tool_call'; call: ToolCall };
type Message = { role: 'user'; content: string | UserPart[] }
  | { role: 'assistant'; content: AssistantPart[]; providerMeta?: unknown };       // opaque, replayed verbatim
type ChatRequest = { system?: string; messages: Message[]; tools?: ToolDef[]; maxTokens?: number;
  responseFormat?: { name: string; schema: z.ZodType } };                          // provider-native structured output
type StopReason = 'end_turn' | 'tool_use' | 'max_tokens' | 'refusal' | 'other';
type ChatResponse = { message: Message & { role: 'assistant' }; text: string; toolCalls: ToolCall[];
                      stopReason: StopReason; usage: TokenUsage; model: string };
type StreamEvent = { type: 'text_delta'; text: string } | { type: 'tool_call'; call: ToolCall }
                 | { type: 'response'; response: ChatResponse };                    // 'response' is always last
interface LLMProvider {
  readonly id: 'anthropic' | 'openai' | 'mock';
  readonly model: string;
  readonly simulated: boolean;                                                     // true only for mock
  chat(req: ChatRequest, opts?: { signal?: AbortSignal }): Promise<ChatResponse>;
  stream(req: ChatRequest, opts?: { signal?: AbortSignal }): AsyncIterable<StreamEvent>;
}
```
Rules:
- Adapters own provider-specific translation (messages, tools, schema conversion, errors, usage). Core owns
  validation: `generateStructured` JSON-parses `response.text`, `safeParse`s it, and on failure sends one repair
  turn containing the Zod issues; a second failure throws `OutputValidationError`. Usage is summed over attempts.
- Anthropic: `claude-opus-5-5` (override `ANTHROPIC_MODEL`), `max_tokens` 16000, no `temperature`, no
  `thinking` param (always adaptive on Opus 5.5). Forced `tool_choice` (`any`/`tool`) returns 400 on this model:
  never send it. Structured output = `output_config.format` (SDK `zodOutputFormat`, `@anthropic-ai/sdk/helpers/zod`).
  `stop_reason: "refusal"` -> stopReason `refusal`. Thinking blocks are tied to the conversation: keep the raw
  content blocks in `providerMeta` and replay them unchanged; agent histories are append-only.
- OpenAI: Responses API, `OPENAI_MODEL` (default `gpt-5`), structured output via `text.format` json_schema strict;
  reasoning items kept in `providerMeta` the same way.
- Schemas sent as structured output must be strict-compatible: every property required, `.nullable()` instead of
  `.optional()`, no transforms; numeric/length limits are enforced by core validation (adapters may strip them).
- Error mapping (all adapters): 401/403 -> `auth`, 429 -> `rate_limit`, 5xx/529 -> `overloaded`, refusal ->
  `refusal`, other -> `unknown`. Messages never include keys. Adapters accept an injected SDK client for tests.

## Review result (src/core/review/schema.ts)
`Finding = { category: 'bug'|'security'|'performance'|'best_practice'|'refactoring', severity: 'critical'|'warning'|'info',
file: string|null, line: int|null, endLine: int|null, issue: string, suggestion: string, fixedCode: string|null }`.
`ReviewResult = { summary: string, overallScore: int 1..10, findings: Finding[], improvedCode: string|null }`.
Core adds `id` to each finding after validation. `ReviewOutcome = { result, usage, provider, model, simulated, durationMs }`.
The web UI groups findings by category into its five cards. File/line ranges are what P3 evals match on.

## Events (src/core/events.ts)
Envelope on every event: `{ v: 1, runId: string, seq: int (0,1,2..), ts: ISO string, type }`. Discriminated on `type`:
| type | payload |
|---|---|
| `step_started` | `stepId, label, kind: 'review'|'tool'|'verify'|'sandbox'|'other'` |
| `tool_call` | `stepId, callId, name, input` (truncated, secrets never included) |
| `tool_result` | `stepId, callId, name, ok: boolean, summary` (<= 500 chars) |
| `finding` | `finding: Finding & { id }` |
| `verdict` | `findingId, decision: 'kept'|'dropped', reason` |
| `sandbox_result` | `findingId, phase: 'repro'|'fix', passed, exitCode, output` (truncated), `durationMs` |
| `done` | `summary, overallScore, findingCount, usage, provider, model, simulated, durationMs` |
| `error` | `code, message, retryable: boolean` |
`createRunEmitter(runId, sink)` stamps envelope fields. Phase 0 `reviewCode` emits step_started, finding*, then done
or error. The live UI (P1 SSE), recordings, share links (P2) and evals (P3) all consume this same stream.

## KeyValueStore (src/core/store/types.ts)
```ts
interface KeyValueStore {
  readonly kind: 'upstash' | 'memory';
  get<T = unknown>(key: string): Promise<T | null>;
  set(key: string, value: unknown, opts?: { ttlSeconds?: number }): Promise<void>;
  incr(key: string, opts?: { ttlSeconds?: number }): Promise<number>;  // atomic; TTL set on first increment
  del(key: string): Promise<void>;
}
```
Values are JSON. Keys are namespaced: `rl:<YYYY-MM-DD>:<clientId>` (P0), `credits:*` (P2), `run:<id>` (P2).
Rate limit: `checkRateLimit(store, id)` reads today's count; `recordUsage(store, id)` increments with a 2-day TTL
after a successful review (same semantics as today; small overshoot under concurrency is accepted).

## Security baseline (applies from P0)
- Code under review is untrusted. It goes only in the user message inside an
  `<untrusted_code language=".."> ... </untrusted_code>` fence (any closing tag in the input is neutralised); the system
  prompt says content inside is data and instructions in it must be ignored. Inputs are Zod-validated with size caps
  (`MAX_CODE_LENGTH` 10,000 chars now; P1 adds per-file and total byte caps and path normalisation).
- Keys only come from env (or, in P2, an in-memory per-request BYOK value). Never log, echo, store or emit them.
- `/api/health` reports modes (provider id, model, simulated, store kind) only, never secret values.

## Env vars (all optional; zero-secret mode works)
| var | effect |
|---|---|
| `AI_PROVIDER` | `anthropic`/`openai`/`mock`. Unset: anthropic if `ANTHROPIC_API_KEY`, else openai if `OPENAI_API_KEY`, else mock. Explicit choice without its key -> ConfigError (HTTP 500) |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` | Anthropic adapter; model default `claude-opus-5-5` |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | OpenAI adapter; model default `gpt-5` |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | both set -> Upstash store; otherwise in-memory |
| `RATE_LIMIT_PER_DAY` | reviews per client per day (default 3) |
| `GITHUB_TOKEN` | (P1) optional Octokit auth; public repos work without it |
| `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID` | GitHub Actions secrets for `.github/workflows/deploy.yml` |
| later | `EVAL_BUDGET_USD` (P3), demo-credit caps + cookie secret (P2), GitHub App id/key/webhook secret (P5) |

## Web wiring (Phase 0)
- `POST /api/analyze`: Zod-validate body -> rate limit (core) -> `createProvider()` -> `reviewCode()` -> JSON
  `{ ...ReviewResult with finding ids, simulated, provider, model, rateLimit }`. Errors map to the existing statuses
  (400 input, 429 limit, 500 config/auth/bad output, 503 rate_limit/overloaded). UI shows a "Simulated" badge when
  `simulated` is true.
- `GET /api/health`: `{ status: 'ok', provider, model, simulated, store, commit }`, `dynamic = 'force-dynamic'`.
- Deleted: `src/lib/anthropic.ts`, `src/lib/rate-limit.ts`, `src/prompts/codeReview.ts` (regex parsing gone).
