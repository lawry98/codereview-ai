# Provider layer: implementation plan

> **Status: draft, awaiting the user's approval.** Don't start the tasks until it's approved.
>
> **For agentic workers:** work test-first (`mattpocock-skills:tdd`): for each step, write the failing test, watch it fail for the right reason, make it pass, then refactor. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** the engine calls models through the AI SDK's own provider packages for Anthropic, OpenAI, Google Gemini and OpenRouter, using one key given per review and Gemini by default. Cost comes from a price table. Rate limits are retried, and an exhausted quota yields a labelled partial report. `npm run review` needs Vercel Sandbox credentials and one provider key, and no AI Gateway key.

**Spec:** `docs/v2-design.md` (Decisions: Providers, Cost accounting, Rate limits and quota, Bring-your-own-key; milestone PL).

**Out of scope:** the web app, invite codes, Turnstile, the sandbox-time cap and anything that stores keys (M3b); mixed-model teams (M5); Sign in with ChatGPT (M6); choosing the final Gemini models (M2). This plan picks a provisional default.

## What changes, in one picture

```
scripts/review.mts ──► resolveCliConfig(env) ──► ModelConfig { provider, apiKey, lead?, seat?, billing, rpm? }
                                                      │
                                                      ▼
                       createReviewModels(config) ──► ReviewModels
                         (src/engine/models.ts)        { lead, seat, ids, pricing, quota, redact }
                           · provider factory made with this key only (no env singletons)
                           · middleware: pacing → 429 retry/classify → provider options
                                                      │
                                                      ▼
reviewPr(url, { models, ... }) ── brief ─► seats ─► merge ─► invariants ─► report
   · cost = tokens × price table (or $0 when billing is "free")
   · quota exhausted ⇒ skip the seats that haven't started, skip the merge call (fallback merge),
     report.partial = true with a caveat; exhausted during the brief ⇒ "unresolved"
   · every error string that reaches the report passes through redact()
```

`models.ts` stays the one deep module that knows about providers. `seat.ts` and `lead.ts` keep taking a plain `LanguageModel` and learn nothing about providers, retries or keys. `review.ts` learns two things only: ask `models.quota` whether the quota is gone, and pass error text through `models.redact`.

## Verified facts this plan relies on

Checked on 2026-12-23 against the npm registry and the package sources:

- `ai@7.0.134` depends on `@ai-sdk/provider@4.0.25` and `@ai-sdk/provider-utils@5.0.57`. The provider releases built on exactly those versions are `@ai-sdk/anthropic@4.0.77`, `@ai-sdk/openai@4.0.90` and `@ai-sdk/google@4.0.92`, all published on 2026-10-08, the same day as `ai@7.0.134`. Newer releases (anthropic 4.0.127, openai 4.0.143, google 4.0.148) pull in a second copy of provider-utils, so don't use them without also upgrading `ai`.
- `@openrouter/ai-sdk-provider@3.1.0` (2026-09-19) has a peer dependency `ai: ^7.0.0`, bundles its own provider-utils and exports `createOpenRouter`.
- All four have peer dependency `zod: ^3.25.76 || ^4.1.8`. The repo pins `zod@4.6.5`.
- `@ai-sdk/google@4.0.92` sends `Output.object` schemas as `generationConfig.responseJsonSchema` (with `structuredOutputs` defaulting to true) and tool input schemas as `parametersJsonSchema`. Its only rewrite is `const` → a one-value `enum`. Any other keyword Gemini doesn't support goes to the API unchanged.
- The Google provider's usage mapping counts `thoughtsTokenCount` in `outputTokens.total` and reports `cachedContentTokenCount` as `inputTokens.cacheRead`.
- `ai`'s built-in retry wraps each model call: 2 retries, starting at 2 s and doubling, and it honours `retry-after-ms`/`retry-after` headers between 0 and 60 s. It doesn't read retry hints from a response body.
- Model ids known to the pinned packages include `gemini-3.8-flash`, `gemini-3.5-flash`, `gemini-3.1-pro-preview` and `gemini-flash-latest` (Google); `claude-opus-5-5` and `claude-sonnet-5-5` (Anthropic); `gpt-6-sol`, `gpt-6.1-sol`, `gpt-6-luna` and `gpt-6-astra` (OpenAI).

**Not verified (ai.google.dev is blocked from the cloud session; WebSearch found only secondary sources that disagree):**

- **Gemini free-tier limits.** Third-party reports for Flash models range from about 5 requests a minute and 20 a day to about 10 a minute and 1,500 a day, per project. One review can make up to 1 + 7 × 40 + 1 = 282 model calls (brief, 7 seats × `SEAT_MAX_STEPS`, merge). If the low figures are right, a full team can't finish on the free tier, and the partial-report path becomes the normal path. The M1 smoke test measures this (Task 9), and the result goes back into `docs/v2-design.md`.
- **Gemini's JSON-schema keyword subset**, and whether Gemini accepts `responseJsonSchema` together with function calling in one request. Task 6 guards the first offline and gives a fallback for the second.
- **The exact 429 / quota error bodies** of each provider. Task 4 cites each provider's error documentation in comments and uses fixture bodies copied from it.

## Global constraints

- Pin exactly: `@ai-sdk/anthropic@4.0.77`, `@ai-sdk/openai@4.0.90`, `@ai-sdk/google@4.0.92`, `@openrouter/ai-sdk-provider@3.1.0`. Don't change `ai@7.0.134`.
- **One key per review:** provider instances are made with `createGoogleGenerativeAI({ apiKey })`, `createAnthropic({ apiKey })`, `createOpenAI({ apiKey })` and `createOpenRouter({ apiKey })` inside `createReviewModels`. Never import the default `google`, `anthropic`, `openai` or `openrouter` instances: they read keys from `process.env`, which would mix a visitor's review with the owner's key. Only `src/engine/config.ts` (the CLI's config) reads key env vars.
- The key never enters a sandbox (security rule 1; `SANDBOX_ENV` stays as it is) and never reaches the report, the evidence log or stdout/stderr: every error string that's stored or printed goes through `redact`.
- Engine code keeps relative imports and stays out of the old app.
- No test makes a network call. Use `src/engine/agents/mock-model.ts` (`MockLanguageModelV4`), `src/engine/sandbox/fake.ts`, `src/engine/sandbox/fake-repo.ts` and an injected `fetch` for provider wire tests.
- Gates after every task: `npm test`, `npm run typecheck` and `npm run lint` (0 problems). Run `npm run build` at the end.

## File structure

| File | Change |
|---|---|
| `package.json`, `package-lock.json` | Add the four provider packages |
| `src/engine/models.ts` | Rewrite: `ProviderId`, `DEFAULT_MODELS`, `createReviewModels(config, opts?)` → `ReviewModels` |
| `src/engine/models.test.ts` | Rewrite: key-per-review wire tests with an injected fetch, defaults, overrides |
| `src/engine/config.ts` (new) | `resolveCliConfig(env)`: provider, key, model overrides, billing, rpm, sandbox credentials |
| `src/engine/config.test.ts` (new) | Missing and invalid credentials, AI Gateway no longer required |
| `src/engine/agents/prices.ts` (new) | `PRICES` table with a source URL and a `checkedOn` date per entry |
| `src/engine/agents/usage.ts` | Drop `gatewayCost`; `usageFrom(steps, pricing)` computes cost from tokens |
| `src/engine/agents/usage.test.ts` | Rewrite for the price table, cache reads, long-context tiers, free billing, unknown models |
| `src/engine/agents/quota.ts` (new) | `classifyModelError`, `QuotaExhaustedError`, `RateLimitedError`, `QuotaState`, retry middleware, pacer |
| `src/engine/agents/quota.test.ts` (new) | Classification fixtures per provider; retry, backoff and quota-trip behaviour on fake timers |
| `src/engine/agents/mock-model.ts` | Drop the gateway `cost` metadata; add `errorStep(status, body, headers?)` |
| `src/engine/agents/seat.ts` | `SeatRun.quotaExhausted?: true`; record redacted error text |
| `src/engine/agents/lead.ts` | Pass `pricing` through to `usageFrom` |
| `src/engine/review.ts` | `ReviewDeps.models: ReviewModels`; quota skip, partial report, redaction |
| `src/engine/report/types.ts`, `report/markdown.ts` | `partial: boolean`, `stamp.billing`; "Partial review" banner; "$0 (free tier)" |
| `src/engine/test-fixtures.ts` | `fakeReviewModels({ lead, seat, ... })` helper |
| `src/engine/schema-subset.test.ts` (new) | Gemini keyword allowlist over every `Output.object` and tool schema, checked on the request the Google provider actually builds |
| `scripts/review.mts` | Use `resolveCliConfig`; `--provider`, `--free-tier`, `--rpm`, `--max-steps`; print "PARTIAL" |
| `.env.example`, `README.md`, `docs/superpowers/plans/2026-10-08-m1-engine-cli.md` | CLI env vars; drop the AI Gateway sentence; Task 16 step 7 credentials → a Gemini key |

---

### Task 1: Dependencies and the provider seam

**Files:** `package.json`, `package-lock.json`, `src/engine/models.ts`, `src/engine/models.test.ts`, `src/engine/test-fixtures.ts`

**Interfaces produced:**

```ts
export type ProviderId = "google" | "anthropic" | "openai" | "openrouter";
export type Billing = "metered" | "free";           // "free": the Gemini free tier or a visitor's own key ⇒ $0 to the owner
export type ModelConfig = {
  provider: ProviderId;
  apiKey: string;
  lead?: string;                                     // provider-native model id, e.g. "gemini-3.8-flash"
  seat?: string;
  billing?: Billing;                                 // default "metered"
  rpm?: number;                                      // optional pacing, Task 5
};
export type ReviewModels = {
  lead: LanguageModel;
  seat: LanguageModel;
  ids: { lead: string; seat: string };               // stamped as "<provider>/<model>", e.g. "google/gemini-3.8-flash"
  pricing: Pricing;                                  // Task 2
  quota: QuotaState;                                 // Task 4
  redact: (text: string) => string;                  // replaces the key (and any 8+ char prefix of it) with "[redacted]"
};
export const DEFAULT_MODELS: Record<ProviderId, { lead: string; seat: string }>;
export function createReviewModels(config: ModelConfig, opts?: { fetch?: typeof fetch }): ReviewModels;
```

- [ ] **Step 1:** `npm install @ai-sdk/anthropic@4.0.77 @ai-sdk/openai@4.0.90 @ai-sdk/google@4.0.92 @openrouter/ai-sdk-provider@3.1.0 --save-exact`. Then run `npm ls @ai-sdk/provider-utils` and expect one 5.0.57 copy shared by `ai` and the three `@ai-sdk/*` packages.
- [ ] **Step 2 (red):** in `models.test.ts`, for each provider, call `createReviewModels({ provider, apiKey: "test-key-123456789" }, { fetch: recordingFetch })`, then call `doGenerate` on the lead model with a one-line prompt. Assert that the recorded request goes to that provider's host and carries the key in that provider's header (`x-goog-api-key` for Google, `x-api-key` for Anthropic, `Authorization: Bearer` for OpenAI and OpenRouter). `recordingFetch` returns a minimal canned success body per provider, built from the provider's documented response shape. Add one test that sets `GOOGLE_GENERATIVE_AI_API_KEY=env-key` in `process.env`, passes `apiKey: "review-key"`, and asserts that only `review-key` goes out.
- [ ] **Step 3 (red):** defaults and overrides. With no `lead`/`seat`, `ids` are `google/<DEFAULT_MODELS.google.lead>` and so on. Overrides are used verbatim, and an empty string counts as unset.
- [ ] **Step 4 (green):** implement with the per-key factories. Provisional defaults:
  - `google`: lead and seat both `gemini-3.8-flash`, the newest Flash id the pinned package knows. Free-tier limits are tightest for Pro models, and M2 decides whether the lead earns a Pro model.
  - `anthropic`: lead `claude-opus-5-5`, seat `claude-sonnet-5-5` (M1's previous defaults, as native ids).
  - `openai`: pick from the pinned package's ids after reading OpenAI's model docs on implementation day. Record the choice and the source in a comment.
  - `openrouter`: `google/gemini-3.8-flash` for both, unless OpenRouter's catalog shows a different id.
- [ ] **Step 5:** add `fakeReviewModels({ lead, seat, billing?, prices?, apiKey? })` to `test-fixtures.ts`. It wraps mock models in the same middleware as `createReviewModels`, so review tests exercise the real retry and redaction paths.
- [ ] **Step 6:** gates; commit `feat(engine): provider packages with one key per review`.

### Task 2: Cost from a price table

**Files:** `src/engine/agents/prices.ts`, `src/engine/agents/usage.ts`, `src/engine/agents/usage.test.ts`, `src/engine/agents/mock-model.ts`, `src/engine/agents/seat.ts`, `src/engine/agents/lead.ts`

**Interfaces:**

```ts
export type Price = {
  inputPerMTok: number; outputPerMTok: number; cacheReadPerMTok?: number;
  longContext?: { aboveInputTokens: number; inputPerMTok: number; outputPerMTok: number; cacheReadPerMTok?: number };
  source: string; checkedOn: string;                 // e.g. "https://…/pricing", "2026-12-23"
};
export const PRICES: Record<string, Price>;          // key "<provider>/<model>"
export type Pricing = { billing: Billing; price: Price | null };
export type Usage = { inputTokens: number; outputTokens: number; costUsd: number | null };   // unchanged shape
export function usageFrom(steps: Array<{ usage: LanguageModelUsage }>, pricing: Pricing): Usage;
```

Rules: `billing: "free"` ⇒ `costUsd: 0`, with tokens still counted for M2. `metered` with no price ⇒ `null` (unmeasured, never guessed, as today). Cost is computed per step: no-cache input × input price, plus cache-read tokens × cache-read price (falling back to the input price), plus output total (which includes reasoning tokens) × output price. A step whose input exceeds `longContext.aboveInputTokens` uses the long-context prices.

- [ ] **Step 1 (red):** usage tests for each rule above, using fixture prices only (no real prices in tests). Remove the `gatewayCost` tests.
- [ ] **Step 2 (green):** implement. Change `seat.ts` and `lead.ts` to call `usageFrom(result.steps, pricing)`, with `pricing` passed in as a new input. Drop `providerMetadata: { gateway: { cost } }` and the `cost` parameter from `mock-model.ts`, and update the review/seat/lead tests that asserted gateway costs.
- [ ] **Step 3:** fill `PRICES` for the default models of all four providers from each provider's pricing page on implementation day. Each entry gets `source` and `checkedOn`. If a page can't be reached, leave the entry out (cost reads "unmeasured") rather than guessing.
- [ ] **Step 4:** gates; commit `feat(engine): cost from a price table instead of AI Gateway`.

### Task 3: Report shows billing and partial reviews

**Files:** `src/engine/report/types.ts`, `src/engine/report/markdown.ts`, `src/engine/report/markdown.test.ts`

- [ ] **Step 1 (red):** markdown tests: when `partial: true`, the header shows `**Partial review.**`, followed by the caveat about which seats completed, before the verdict. With `stamp.billing: "free"`, cost renders as `$0 (free tier or visitor key)`. With metered billing and `costUsd: null`, it renders `unmeasured`, as now.
- [ ] **Step 2 (green):** add `partial: boolean` and `stamp.billing: Billing` to `ReviewReport` and render them. Every untrusted string still goes through the existing escaping.
- [ ] **Step 3:** gates; commit `feat(engine): report billing and partial reviews`.

### Task 4: 429 backoff and quota exhaustion

**Files:** `src/engine/agents/quota.ts`, `src/engine/agents/quota.test.ts`, `src/engine/agents/mock-model.ts`, `src/engine/models.ts`

**Interfaces:**

```ts
export type ModelErrorKind =
  | { kind: "rate-limited"; retryAfterMs?: number }
  | { kind: "quota-exhausted"; detail: string }
  | { kind: "other" };
export function classifyModelError(error: unknown): ModelErrorKind;   // unwraps ai's RetryError.lastError
export class QuotaExhaustedError extends Error {}                     // not retryable
export class RateLimitedError extends Error {}                        // thrown after our retries, not retryable by ai
export class QuotaState { trip(detail: string): void; get exhausted(): string | null }
export function rateLimitMiddleware(state: QuotaState, opts?: { maxAttempts?: number; maxWaitMs?: number; sleep?: (ms: number, signal?: AbortSignal) => Promise<void> }): LanguageModelMiddleware;
```

Classification, with each rule citing the provider's error docs in a comment and tested against a fixture body copied from those docs:

| Provider | Rate-limited (retry) | Quota exhausted (stop) |
|---|---|---|
| Google | 429 `RESOURCE_EXHAUSTED` with a per-minute `QuotaFailure` violation; `RetryInfo.retryDelay` (e.g. `"37s"`) becomes `retryAfterMs` | 429 `RESOURCE_EXHAUSTED` whose violation `quotaId` is per-day (contains `PerDay`) |
| OpenAI | 429 with any code other than `insufficient_quota` | 429 `insufficient_quota` |
| Anthropic | 429 `rate_limit_error`, 529 `overloaded_error` | 400 whose message says the credit balance is too low |
| OpenRouter | 429 | 402 (insufficient credits) |

Middleware behaviour (`wrapGenerate`):

1. If `state.exhausted`, throw `QuotaExhaustedError` without calling the API.
2. Call the model. On `rate-limited`, wait `retryAfterMs`, or exponential backoff with jitter (2 s, 4 s, 8 s …), each wait capped at `maxWaitMs` (default 90 s), for up to `maxAttempts` (default 6). Respect the call's abort signal. If attempts run out, throw `RateLimitedError`, which `ai`'s own retry won't multiply.
3. On `quota-exhausted`, call `state.trip(detail)` and throw `QuotaExhaustedError`.
4. Anything else is rethrown unchanged, so `ai`'s normal retries for 5xx errors still apply.

- [ ] **Step 1 (red):** a table test of `classifyModelError` over the fixtures, including a `RetryError` wrapping a 429 and a non-API error.
- [ ] **Step 2 (red):** middleware tests on fake timers with `errorStep(429, body)` from `mock-model.ts`: it retries and then succeeds; it honours the `retryDelay` from the body; it gives up with `RateLimitedError` after `maxAttempts`; a per-day quota trips the shared state, and the next call on *another* model sharing the state fails fast with zero API calls; an abort during a wait rejects promptly.
- [ ] **Step 3 (green):** implement. `createReviewModels` wraps both models with one shared `QuotaState` per review.
- [ ] **Step 4:** gates; commit `feat(engine): back off on 429s and stop cleanly when quota runs out`.

### Task 5: Optional request pacing

**Files:** `src/engine/agents/quota.ts`, `src/engine/agents/quota.test.ts`, `src/engine/models.ts`

A per-review pacer shared by the lead and seat models spaces calls at least `60_000 / rpm` ms apart. It's off unless `config.rpm` is set. Retries handle limits on their own; the pacer just avoids burning them when the limit is known.

- [ ] **Step 1 (red):** on fake timers, with `rpm: 6`, four concurrent calls start at 0, 10, 20 and 30 s. Without `rpm`, they start together.
- [ ] **Step 2 (green):** add `pacingMiddleware(pacer)` as the outermost middleware. Gates; commit `feat(engine): optional per-review request pacing`.

### Task 6: Gemini's JSON-schema subset

**Files:** `src/engine/schema-subset.test.ts`, possibly `src/engine/agents/schemas.ts` and `src/engine/agents/tools.ts`

The test checks the request the Google provider really builds, not our own conversion. It runs `createReviewModels({ provider: "google", … }, { fetch: recordingFetch })`, calls `generateText` with each `Output.object` schema (`SeatReportSchema`, `BriefSchema`, `MergedSchema`) and with the seat tools, then walks `generationConfig.responseJsonSchema` and every `parametersJsonSchema` in the recorded body.

- [ ] **Step 1 (red):** assert that every keyword found is in an allowlist. Start from the conservative set `type, properties, required, items, enum, description, title, anyOf, nullable, format, minimum, maximum, minItems, maxItems, propertyOrdering, additionalProperties`. On implementation day, confirm it against Gemini's structured-output docs; that page is blocked from the cloud session, so read it locally or ask the user to allow `ai.google.dev`. Also assert that there's no `$ref`/`$defs`, and no `pattern` or `const` left after the provider's rewrite.
- [ ] **Step 2 (green):** if a keyword fails (for example `$schema`, or `$ref` from a schema used in two places), fix it at the source in `schemas.ts`/`tools.ts`, for instance by inlining reused objects, rather than post-processing provider requests. Gemini ignores unsupported keywords instead of rejecting them, so constraints the code relies on must keep being enforced in code: `capSeatReport` and the invariants already enforce counts and evidence, and the test documents that.
- [ ] **Step 3: tools plus JSON mode.** Seats send tools and `Output.object` in the same call. If the smoke test (Task 9) shows that the chosen Gemini model rejects that combination, switch `runSeat` to two phases: a tool loop without `output`, then one call with `Output.object`, no tools, and the loop's `response.messages`. That keeps the forced final report. Write the test for the two-phase path only if it's needed, and don't build it speculatively.
- [ ] **Step 4:** gates; commit `test(engine): keep schemas inside Gemini's JSON-schema subset`.

### Task 7: Partial reviews in the orchestrator, and redaction

**Files:** `src/engine/review.ts`, `src/engine/review.test.ts`, `src/engine/agents/seat.ts`, `src/engine/agents/seat.test.ts`

- [ ] **Step 1 (red), all with `fakeReviewModels` and the fake sandbox:**
  - The seat model hits a per-day quota on seat 2 of 4, with concurrency 1. Seats 3 and 4 are never started and no sandbox is created for them. The merge model is never called, and the report comes from `fallbackMerge`. `report.partial === true`, and a caveat says "Partial review: the google quota ran out; 1 of 4 seats completed." The snapshot is still deleted.
  - The quota runs out during the brief: the outcome is `{ kind: "unresolved", problems: ["The model provider's quota ran out before the review began: …"] }` and the snapshot is deleted.
  - The quota runs out during the merge: the review falls back to `fallbackMerge` with `partial: true`.
  - A seat's model throws an error whose message contains the API key. Neither the report JSON nor the rendered markdown contains the key; it reads `[redacted]` instead.
  - With no quota problem, `partial === false` and the existing review tests pass unchanged apart from the cost fixtures.
- [ ] **Step 2 (green):** `ReviewDeps.models` becomes `ReviewModels`. Before each seat starts, check `models.quota.exhausted` and, if it's set, return a skipped `SeatRun` (`quotaExhausted: true`, no sandbox). Skip the merge call when the quota is exhausted. Pass `seat.error`, merge-failure reasons and seat `notChecked` text through `models.redact`. `runSeat` marks `quotaExhausted` when it catches `QuotaExhaustedError`.
- [ ] **Step 3:** gates; commit `feat(engine): finish with completed seats when quota runs out`.

### Task 8: CLI config and credentials check

**Files:** `src/engine/config.ts`, `src/engine/config.test.ts`, `scripts/review.mts`, `.env.example`, `README.md`, `docs/superpowers/plans/2026-10-08-m1-engine-cli.md`

```ts
export const KEY_ENV: Record<ProviderId, string> = {
  google: "GOOGLE_GENERATIVE_AI_API_KEY", anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY", openrouter: "OPENROUTER_API_KEY",
};
export function resolveCliConfig(env: Partial<NodeJS.ProcessEnv>, flags: { provider?: string; freeTier?: boolean; rpm?: string }):
  { ok: true; models: ModelConfig } | { ok: false; problems: string[] };
```

- [ ] **Step 1 (red):** tests:
  - The provider defaults to `google`, and `--provider` or `PROOFREAD_PROVIDER` picks another.
  - An unknown provider lists the four valid ones.
  - A missing key names the exact env var for the chosen provider.
  - Missing Vercel Sandbox credentials are still reported: `VERCEL_OIDC_TOKEN`, or `VERCEL_TOKEN` + `VERCEL_TEAM_ID` + `VERCEL_PROJECT_ID`, as today.
  - `AI_GATEWAY_API_KEY` is neither required nor read.
  - `PROOFREAD_LEAD_MODEL` and `PROOFREAD_SEAT_MODEL` override the models, and empty means unset.
  - `--free-tier` sets `billing: "free"`.
  - `--rpm` must be a positive integer.
  - Both problems are reported together when both are missing.
- [ ] **Step 2 (green):** implement. `scripts/review.mts` replaces `missingCredentials` and `resolveModels` with `resolveCliConfig` + `createReviewModels`, adds `--provider`, `--free-tier`, `--rpm` and `--max-steps` (which feeds `limits.seatMaxSteps` and is useful on low free-tier quotas), prints `PARTIAL` next to the verdict when `report.partial` is set, and passes any error it prints through `models.redact`.
- [ ] **Step 3:** docs:
  - `.env.example` gains a commented CLI block (provider, the four key names, model overrides).
  - The README's "Run the CLI" drops the AI Gateway sentence and shows a free Gemini key instead.
  - M1 plan Task 16 step 7, item 2, becomes `GOOGLE_GENERATIVE_AI_API_KEY=...` (a free key from Google AI Studio) plus `--free-tier`.
- [ ] **Step 4:** run all gates, including `npm run build`; commit `feat(cli): pick a provider and key per review; no AI Gateway`.

### Task 9: Hand-off for the M1 smoke test (needs the user)

Don't run this in the cloud: there are no model or Vercel credentials, and the hosts are blocked. Report to the user:

- [ ] The smoke-test steps from M1 plan Task 16 step 7 (as updated in Task 8): `vercel link`, `vercel env pull .env.local`, `GOOGLE_GENERATIVE_AI_API_KEY` from Google AI Studio, then `npm run review -- <PR URL> --free-tier`. If the free tier rejects bursts, add `--rpm 5`, and add `--max-steps 15` if daily quota is the problem.
- [ ] What to record from the run, to put back into `docs/v2-design.md`: model calls made, 429s seen and of which kind, whether the review finished or came back partial, the AI Studio rate-limit page's figures for the chosen model, and whether Gemini accepted tools plus JSON mode in one call (if not, do Task 6 step 3).
- [ ] M1 is done, and its plan's checkboxes get ticked, only when that run passes the spot-checks listed in Task 16 step 7.

## Risks

| Risk | What this plan does about it |
|---|---|
| Free-tier daily quota is smaller than one review (up to 282 calls) | Partial reports, `--max-steps`, `--rpm`, and the smoke test measures it. If real limits are this low, owner-paid live reviews on the free tier need rethinking in M3b, recorded in `docs/v2-design.md` (not decided here). |
| Gemini rejects JSON mode with tools | Task 6 step 3 fallback (two-phase seat) |
| Gemini silently ignores a schema keyword | Task 6 allowlist test; counts and evidence stay enforced in code |
| Provider error formats differ from the fixtures | Classification falls back to `other`, which is rethrown, so `ai`'s retries and the seat's existing failure path still apply; fixtures cite their docs |
| A provider echoes the key in an error | `redact` on every stored or printed error string; Task 7 test |
| OpenAI's Responses API stores requests by default | The provider-options middleware sets `store: false` for OpenAI (the option exists in `@ai-sdk/openai@4.0.90`), with a wire test in Task 1 |
