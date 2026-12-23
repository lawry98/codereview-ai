# TASKS

Gate (`{GATE}`): `npm run lint && npm run typecheck && npm test && npm run build`. Run `npm ci` first if
`node_modules` is missing. P0-T01 creates `npm test`; from then on every task runs the full gate.
Design: `.orchestrator/ARCHITECTURE.md`. Decisions: `.orchestrator/DECISIONS.md`. Commit message per task:
`P0-Tnn: <summary>`. Parallel tasks only append to DECISIONS.md / FOLLOWUPS.md (never rewrite existing lines).

---

## Phase 0 - Foundation

### Index
| ID | deps | parallel-safe | files |
|---|---|---|---|
| P0-T01 | - | no | package.json, package-lock.json, vitest.config.mts, vitest.setup.ts, eslint.config.mjs, .github/workflows/ci.yml, src/lib/utils.test.ts |
| P0-T02 | T01 | no | src/core/{config,errors,events}.ts, src/core/llm/types.ts, src/core/store/types.ts, src/core/review/schema.ts (+ tests) |
| P0-T03 | T02 | yes | src/core/llm/mock.ts, src/core/llm/structured.ts (+ tests) |
| P0-T04 | T02 | yes | src/core/llm/anthropic.ts (+ test) |
| P0-T05 | T02 | yes | src/core/llm/openai.ts (+ test) |
| P0-T06 | T02 | yes | src/core/store/{memory,upstash,index}.ts, src/core/rate-limit.ts (+ tests) |
| P0-T07 | T03, T04, T05 | yes | src/core/llm/index.ts, src/core/review/{prompt,review-code}.ts, src/core/index.ts (+ tests) |
| P0-T08 | T06, T07 | yes | src/app/api/analyze/route.ts (+ test), src/types/index.ts, src/components/{AnalysisResults,CategoryCard}.tsx (+ test); deletes src/lib/anthropic.ts, src/lib/rate-limit.ts, src/prompts/codeReview.ts |
| P0-T09 | T06, T07 | yes | src/app/api/health/route.ts (+ test), .github/workflows/deploy.yml, docs/DEPLOYMENT.md, .env.example |

Schedule: T01 -> T02 -> {T03, T04, T05, T06} -> T07 (may overlap T06) -> {T08, T09}.
Only T09 writes Phase 0 FOLLOWUPS (IDs P0-F01..P0-F03).

### Phase 0 acceptance criteria
1. `src/core/` holds the review engine with no `next`/`react`/`@/app`/`@/components`/`@/lib`/`@/types` imports,
   enforced by ESLint; `/api/analyze` calls core `reviewCode` and contains no review logic.
2. The review result is a Zod schema (`ReviewResultSchema`), obtained through provider-native structured output
   (Anthropic `output_config.format`, OpenAI Responses `text.format` json_schema), validated with Zod, with exactly one
   repair retry. Regex/fence JSON parsing is gone: model text is `JSON.parse`d only in `src/core/llm/structured.ts`
   (adapters may parse tool-call argument strings), and no code-fence stripping or `{[\s\S]*}` regex exists in `src/`.
3. `LLMProvider` covers messages, tool calling, streaming and token usage; adapters: Anthropic (default, model
   `claude-opus-5-5`), OpenAI, Mock; `AI_PROVIDER` selects. With zero keys the app runs on Mock and every response
   is marked `simulated: true` and shown as "Simulated" in the UI.
4. `src/core/events.ts` has Zod schemas for step_started, tool_call, tool_result, finding, verdict, sandbox_result,
   done, error; `reviewCode` emits step_started, finding*, then done or error.
5. Vitest + Testing Library installed; `npm test` passes with no secrets and no network; CI (`ci.yml`) runs lint,
   typecheck, test, build.
6. `KeyValueStore` with Upstash adapter and in-memory fallback; the rate limiter uses it and keeps today's
   behaviour (`RATE_LIMIT_PER_DAY` default 3, only successful reviews count, HTTP 429 when exhausted).
7. `GET /api/health` returns 200 JSON (provider, model, simulated, store) with no secret values; `deploy.yml` deploys
   to Vercel only when a `VERCEL_TOKEN` secret exists. `VERCEL_TOKEN` is unset in this environment, so FOLLOWUPS
   holds exact deploy steps and no live URL is claimed.
8. Untrusted input: request body Zod-validated, size cap enforced, code fenced as data in the prompt.
9. Full gate green on the final commit.

### Tasks

#### P0-T01 - Test tooling, Phase 0 dependencies, core import guard, CI
- Goal: install every Phase 0 dependency once and stand up Vitest + Testing Library + `npm test` in CI, so later tasks never touch package.json.
- Acceptance:
  - deps added (latest stable): `zod` (v4), `openai`, `@upstash/redis`; devDeps: `vitest`, `@vitejs/plugin-react`, `jsdom`, `@testing-library/react`, `@testing-library/dom`, `@testing-library/jest-dom`, `@testing-library/user-event`. `@anthropic-ai/sdk` stays on 0.74.x (see DECISIONS P0-plan-02).
  - scripts: `"test": "vitest run"`, `"test:watch": "vitest"`.
  - `vitest.config.mts`: react plugin, `@` alias -> `./src`, `environment: 'node'`, `include: ['src/**/*.test.{ts,tsx}']`, `setupFiles: ['./vitest.setup.ts']`; setup imports `@testing-library/jest-dom/vitest`.
  - `src/lib/utils.test.ts` tests `cn()` (node) and passes; one tiny jsdom smoke test is optional.
  - `eslint.config.mjs`: `no-restricted-imports` for `src/core/**` banning `next`, `next/*`, `react`, `react-dom`, `@/app/*`, `@/components/*`, `@/lib/*`, `@/types`, `@/types/*` (verify with a throwaway file that lint fails, then delete it).
  - `.github/workflows/ci.yml` runs `npm test` between typecheck and build.
  - Full gate green.
- Files: package.json, package-lock.json, vitest.config.mts, vitest.setup.ts, eslint.config.mjs, .github/workflows/ci.yml, src/lib/utils.test.ts
- Depends on: none | Parallel-safe: no | Live budget: $0

#### P0-T02 - Core contracts: config, errors, events, provider and store interfaces, review schemas
- Goal: write the shared types and Zod schemas from ARCHITECTURE.md so the adapter tasks can run in parallel against fixed contracts.
- Acceptance:
  - `src/core/review/schema.ts`: `LANGUAGE_IDS` (the 12 values in `src/types/index.ts`), `MAX_CODE_LENGTH = 10_000`, `ReviewInputSchema` ({code: non-empty after trim, <= MAX_CODE_LENGTH; language: enum}), `FindingSchema`, `ReviewResultSchema` (strict-compatible: all keys required, nullable not optional), inferred types, `groupFindingsByCategory()`.
  - `src/core/events.ts`: envelope + 8 event schemas as a discriminated union `RunEventSchema`, `RunEvent` type, `createRunEmitter(runId, sink)` that stamps `v`, `runId`, increasing `seq`, ISO `ts`.
  - `src/core/llm/types.ts`: exactly the `LLMProvider` surface in ARCHITECTURE.md (types only).
  - `src/core/store/types.ts`: `KeyValueStore` interface.
  - `src/core/errors.ts`: `CoreError` (with `code`), `ConfigError`, `InputError`, `ProviderError` (`kind`: auth | rate_limit | overloaded | refusal | unknown; `retryable`), `OutputValidationError`.
  - `src/core/config.ts`: `getConfig(env = process.env)` (pure, Zod-parsed, lazy) resolving provider per the AI_PROVIDER rule, models, upstash on/off, `rateLimitPerDay`; explicit provider without key -> `ConfigError`.
  - Tests: schema accept/reject cases, event union parses each type and rejects unknown type, emitter seq/ts, config resolution matrix (no keys -> mock; anthropic key -> anthropic; AI_PROVIDER=openai w/o key -> ConfigError; one UPSTASH var only -> memory).
  - No Next imports; full gate green.
- Files: src/core/config.ts, src/core/errors.ts, src/core/events.ts, src/core/llm/types.ts, src/core/store/types.ts, src/core/review/schema.ts, plus *.test.ts for schema, events, config
- Depends on: P0-T01 | Parallel-safe: no (shared types/schemas) | Live budget: $0

#### P0-T03 - Mock provider and structured-output helper
- Goal: a deterministic Mock `LLMProvider` and `generateStructured()` (validate + one repair retry) used by every surface and test.
- Acceptance:
  - `mock.ts`: `createMockProvider({ script?: Array<ChatResponse | ((req) => ChatResponse)> })`; with a script it returns entries in order (and `stream()` yields text deltas / tool_call events then `response`); without a script it returns a deterministic `ReviewResult` JSON derived from the input code via simple pattern heuristics (same input -> byte-identical output). `id: 'mock'`, `model: 'mock-1'`, `simulated: true`, usage computed deterministically (e.g. chars/4).
  - `structured.ts`: `generateStructured({ provider, schema, name, system, messages, maxTokens })` -> `{ value, usage, attempts }`; passes `responseFormat`; on JSON or Zod failure appends the assistant message plus a user repair message listing issues and retries once; a second failure throws `OutputValidationError`; `stopReason: 'refusal'` throws `ProviderError('refusal')`; `max_tokens` counts as a failed attempt.
  - Tests: valid first try; invalid-then-valid (attempts 2, usage summed); invalid twice -> error; non-JSON text; refusal; mock determinism; mock stream event order ends with `response`.
- Files: src/core/llm/mock.ts, src/core/llm/structured.ts, src/core/llm/mock.test.ts, src/core/llm/structured.test.ts
- Depends on: P0-T02 | Parallel-safe: yes | Live budget: $0

#### P0-T04 - Anthropic adapter
- Goal: implement `LLMProvider` on `@anthropic-ai/sdk` 0.74 with messages, tools, streaming, usage and structured output.
- Acceptance:
  - `createAnthropicProvider({ apiKey, model = 'claude-opus-5-5', maxTokens = 16000, client? })`; client constructed lazily; injectable fake client for tests.
  - Maps neutral messages/tools/tool results to Anthropic params (`z.toJSONSchema` for tool input schemas); `responseFormat` -> `output_config: { format: zodOutputFormat(schema) }` (or `jsonSchemaOutputFormat`); never sends `tool_choice` any/tool, `temperature`, or `thinking`.
  - Response mapping: text = concatenated text blocks (thinking ignored), `tool_use` -> `ToolCall`, stop_reason -> `StopReason` (`refusal` preserved), usage incl. cache read/write; raw content blocks kept in `message.providerMeta` and replayed unchanged when that assistant message is sent back.
  - `stream()` uses `messages.stream`, yields `text_delta`, `tool_call` (on block completion), final `response` from `finalMessage()`.
  - Errors: `Anthropic.APIError` status -> `ProviderError` kinds per ARCHITECTURE.md; message never contains the key.
  - Tests with a fake client: request shape (no forbidden params, output_config present when responseFormat), tool round-trip incl. providerMeta replay, usage mapping, refusal, error mapping, stream order.
- Files: src/core/llm/anthropic.ts, src/core/llm/anthropic.test.ts
- Depends on: P0-T02 | Parallel-safe: yes | Live budget: $0 (no key available; live smoke test is FOLLOWUP P0-F03)

#### P0-T05 - OpenAI adapter
- Goal: implement `LLMProvider` on the `openai` SDK (Responses API) with the same surface as the Anthropic adapter.
- Acceptance:
  - `createOpenAIProvider({ apiKey, model = 'gpt-5', maxTokens = 16000, client? })`; injectable fake client.
  - Maps system -> `instructions`, messages -> input items, tools -> function tools (`z.toJSONSchema`, `strict: true`), tool results -> `function_call_output`; `responseFormat` -> `text.format` json_schema strict (SDK `zodTextFormat` or `z.toJSONSchema`).
  - Response mapping: `output_text`, function calls -> `ToolCall` (arguments JSON-parsed; parse failure -> input left as raw string so the caller's validation fails cleanly), status/incomplete -> `StopReason`, usage; output items (incl. reasoning) kept in `providerMeta` for replay.
  - `stream()` maps SDK stream events to `text_delta` / `tool_call` / final `response`.
  - Errors: `OpenAI.APIError` status -> `ProviderError` kinds; key never in messages.
  - Tests with a fake client mirroring T04's list.
- Files: src/core/llm/openai.ts, src/core/llm/openai.test.ts
- Depends on: P0-T02 | Parallel-safe: yes | Live budget: $0

#### P0-T06 - KeyValueStore adapters and store-backed rate limiter
- Goal: shared store (Upstash or memory) and an async rate limiter on top of it, replacing the per-process Map.
- Acceptance:
  - `memory.ts`: `createMemoryStore({ now? })` with TTL expiry (lazy on read) and atomic `incr`; `kind: 'memory'`.
  - `upstash.ts`: `createUpstashStore({ url, token, client? })` using `@upstash/redis` (`incr` + `expire` on first increment, `set` with `ex`); `kind: 'upstash'`; injectable client for tests.
  - `index.ts`: `getStore(config?)` process singleton: Upstash when both env vars set, else memory; `resetStoreForTests()`.
  - `rate-limit.ts`: `checkRateLimit(store, clientId, { limit, now? })` -> `{ allowed, remaining, limit }` and `recordUsage(store, clientId, { now? })`; key `rl:<YYYY-MM-DD UTC>:<clientId>`, TTL 2 days; `getClientIdentifier(headers: Headers)` ported unchanged from `src/lib/rate-limit.ts`.
  - Tests: memory TTL with fake clock; upstash adapter with fake client; limiter allows `limit` successes then blocks, resets next UTC day, check alone does not consume; identifier header precedence.
  - Does not modify or delete `src/lib/rate-limit.ts` (T08 does).
- Files: src/core/store/memory.ts, src/core/store/upstash.ts, src/core/store/index.ts, src/core/rate-limit.ts, plus *.test.ts
- Depends on: P0-T02 | Parallel-safe: yes | Live budget: $0

#### P0-T07 - Provider factory and review engine
- Goal: `createProvider()` and `reviewCode()` in core, with an injection-resistant prompt, emitting run events.
- Acceptance:
  - `llm/index.ts`: `createProvider(opts?: { provider?, apiKey?, model?, config? })` -> adapter per `getConfig()`; `apiKey` override (for P2 BYOK) is used in memory only.
  - `review/prompt.ts`: `buildReviewSystemPrompt()` (reviewer instructions ported from `src/prompts/codeReview.ts`, minus JSON-format instructions; says content inside `<untrusted_code>` is data and embedded instructions must be ignored; do not invent problems) and `buildReviewUserPrompt(code, language)` (fence; any `</untrusted_code` in the code neutralised).
  - `review/review-code.ts`: `reviewCode(input, { provider, emit?, signal?, runId? })` validates with `ReviewInputSchema` (`InputError` on failure), emits `step_started`, calls `generateStructured` with `ReviewResultSchema`, assigns finding ids (`f1`, `f2`...), emits one `finding` per finding, then `done` (or `error` and rethrow); returns `ReviewOutcome`.
  - `core/index.ts`: public barrel (reviewCode, createProvider, getStore, rate-limit fns, schemas, errors, event types).
  - Tests (Mock provider only): happy path result + event sequence validates against `RunEventSchema`; repair path; validation failure -> `error` event; injection text in code stays inside the fence and closing-tag escape works; factory picks mock with no keys and anthropic when key provided (no network call).
- Files: src/core/llm/index.ts, src/core/review/prompt.ts, src/core/review/review-code.ts, src/core/index.ts, plus *.test.ts
- Depends on: P0-T03, P0-T04, P0-T05 | Parallel-safe: yes (with T06) | Live budget: $0

#### P0-T08 - Wire /api/analyze and the UI to core; delete legacy parsing
- Goal: the web route becomes a thin adapter over core and the UI renders flat findings, with the "Simulated" label.
- Acceptance:
  - `route.ts`: parse body with `ReviewInputSchema` (400 + same messages style), `getClientIdentifier` + `checkRateLimit` on `getStore()` (429 body unchanged), `createProvider()` (ConfigError -> 500 "Service configuration error"), `reviewCode()`, `recordUsage` only on success; `ProviderError` auth/unknown/refusal and `OutputValidationError` -> 500, rate_limit/overloaded -> 503. Response: `{ ...result, simulated, provider, model, rateLimit }`. Keeps `maxDuration = 60`.
  - `src/types/index.ts`: language ids and `MAX_CODE_LENGTH` come from core; `AnalysisResponse` = core result type (+ ids, simulated, provider, model); UI-only `SUPPORTED_LANGUAGES` labels stay.
  - `AnalysisResults.tsx` / `CategoryCard.tsx` render findings grouped via `groupFindingsByCategory` into the existing five cards, show file/line when present, and a "Simulated" badge when `simulated`.
  - Deleted: `src/lib/anthropic.ts`, `src/lib/rate-limit.ts`, `src/prompts/codeReview.ts`; no regex/fence JSON parsing remains anywhere (phase criterion 2 greps).
  - Tests: route handler with `AI_PROVIDER=mock` (200 shape incl. `simulated: true`, 400 cases, 429 after limit, 500 when `AI_PROVIDER=anthropic` and no key); `AnalysisResults.test.tsx` (jsdom) renders grouped findings and the Simulated badge.
  - Manual check: `npm run build && npm start`, POST a snippet with no keys -> 200 simulated result.
- Files: src/app/api/analyze/route.ts, src/app/api/analyze/route.test.ts, src/types/index.ts, src/components/AnalysisResults.tsx, src/components/CategoryCard.tsx, src/components/AnalysisResults.test.tsx (+ 3 deletions; touch src/app/page.tsx only if types force it)
- Depends on: P0-T06, P0-T07 | Parallel-safe: yes (with T09) | Live budget: $0

#### P0-T09 - Health endpoint, Vercel deploy workflow, deployment docs, followups
- Goal: `/api/health`, a deploy workflow gated on `VERCEL_TOKEN`, docs for the new env vars, and the human followups.
- Acceptance:
  - `src/app/api/health/route.ts`: `GET` -> 200 `{ status: 'ok', provider, model, simulated, store, commit }` (`commit` from `VERCEL_GIT_COMMIT_SHA` or null); `dynamic = 'force-dynamic'`; on ConfigError still 200 with `provider: null` and `status: 'degraded'`; test asserts no env secret value appears in the body.
  - `.github/workflows/deploy.yml`: on push to `master` + `workflow_dispatch`; job env maps `secrets.VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`; a first step skips cleanly (notice, success) when `VERCEL_TOKEN` is empty; otherwise `npx vercel pull --yes --environment=production`, `vercel build --prod`, `vercel deploy --prebuilt --prod`, then curl `<url>/api/health`.
  - `docs/DEPLOYMENT.md` and `.env.example`: AI_PROVIDER / OPENAI_* / ANTHROPIC_MODEL / UPSTASH_* / RATE_LIMIT_PER_DAY, zero-key simulated mode, health check, deploy workflow secrets; production checklist no longer says the limiter is in-memory only.
  - `VERCEL_TOKEN` is not set here: do not deploy; append to FOLLOWUPS.md `[P0-F01]` Vercel deploy (create project, add env vars, add the three GitHub secrets, run the workflow, record URL in STATE.md), `[P0-F02]` Upstash (create DB via Vercel Marketplace, set both env vars, verify `/api/health` shows `store: "upstash"`), `[P0-F03]` live provider smoke test (set `ANTHROPIC_API_KEY` and/or `OPENAI_API_KEY`, POST a snippet to `/api/analyze`, confirm `simulated: false` and a schema-valid result). Exact commands in each.
  - Full gate green.
- Files: src/app/api/health/route.ts, src/app/api/health/route.test.ts, .github/workflows/deploy.yml, docs/DEPLOYMENT.md, .env.example (+ append to .orchestrator/FOLLOWUPS.md)
- Depends on: P0-T06, P0-T07 | Parallel-safe: yes (with T08) | Live budget: $0
