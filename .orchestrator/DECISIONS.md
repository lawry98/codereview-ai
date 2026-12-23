# DECISION RULE
When anything is ambiguous, contradictory or stuck, take the first option that applies:
1. What THE PLAN and PHASE NOTES say.
2. What the existing code and `ARCHITECTURE.md` already do.
3. The officially recommended or industry-standard approach for the stack.
4. The simplest option that meets the acceptance criteria.
5. The most reversible option.
Log it in DECISIONS.md and continue. If something needs what only a human can provide (an API key, an account, app registration, DNS, publishing), build against an interface or env var with a mock or fallback, make the gate pass without it, record the exact steps in FOLLOWUPS.md, and continue.

# LOG
Format: `[ID] situation → options → chosen (why)`

[P0-plan-01] Structured output mechanism: plan allows forced tool use or structured output; Opus 5.5 returns 400 on forced tool_choice (any/tool) → use provider-native structured output (Anthropic `output_config.format` via SDK `zodOutputFormat`; OpenAI Responses `text.format` json_schema strict), Zod validation + one repair retry in core `generateStructured` (rule 1 + 3: only option the current model accepts; validation lives in one place).
[P0-plan-02] Anthropic SDK version: upgrade to 1.x vs keep 0.74.0 → keep 0.74.x (it already ships `output_config` and `helpers/zod` with zod ^3.25||^4 peer; no key to verify a major upgrade; rule 2 + 5).
[P0-plan-03] Default provider when AI_PROVIDER unset → anthropic if ANTHROPIC_API_KEY, else openai if OPENAI_API_KEY, else mock; explicit AI_PROVIDER without its key → ConfigError (HTTP 500). Mock output always carries `simulated: true` and the UI shows "Simulated" (rule 1: zero-secret operation + never present simulated output as real).
[P0-plan-04] OpenAI adapter API: Chat Completions vs Responses → Responses API (rule 3: OpenAI's recommended API for new work; supports tools, streaming, json_schema, usage). Default model `gpt-5`, overridable via OPENAI_MODEL; unverified without a key (FOLLOWUP P0-F03).
[P0-plan-05] Review result shape: keep nested `categories` object vs flat findings → flat `findings[]` with `category` (bug|security|performance|best_practice|refactoring), `file`, `line`, `endLine`; UI groups into its five cards (rule 4: one schema serves events, agent, evals' file/line matching and UI).
[P0-plan-06] Rate limiting semantics on the shared store → keep check-then-record (only successful reviews count, as today) with `incr` on key `rl:<UTC day>:<client>` and a 2-day TTL instead of pruning; small overshoot under concurrent requests accepted (rule 2 + 4).
[P0-plan-07] Location of rate limiting/client-id code → `src/core/rate-limit.ts` (only uses the Web `Headers` API, reused by P2 demo credits); `src/lib/anthropic.ts`, `src/lib/rate-limit.ts`, `src/prompts/codeReview.ts` deleted in P0-T08 (rule 1: shared logic in core).
[P0-plan-08] Thinking/reasoning replay for tool loops → assistant messages carry opaque `providerMeta` (raw Anthropic content blocks / OpenAI output items) replayed verbatim; histories append-only (rule 3: Opus 5.5 ties thinking blocks to the conversation).
[P0-plan-09] Anthropic server-side refusal `fallbacks` (beta) → not used in Phase 0; adapter maps `stop_reason: "refusal"` to `ProviderError('refusal')` (rule 5: beta param not typed in SDK 0.74 and unverifiable without a key; revisit with a live key).
[P0-plan-10] Config loading → `getConfig(env)` is lazy and pure; no SDK client is built at module load (rule 4: `next build`, CI and tests must run with zero secrets; today's `src/lib/anthropic.ts` builds the client at import).
[P0-plan-11] Test layout → colocated `src/**/*.test.ts(x)`, Vitest node environment by default, jsdom via per-file `// @vitest-environment jsdom` docblock (rule 3/4: Vitest-recommended, no extra config projects).
[P0-plan-12] Task P0-T02 lists 6 small contract files (above the ~5-file guideline) → keep as one task, because all are shared types/schemas that must land before the parallel adapter tasks (rule 4).
