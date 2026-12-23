/**
 * Public API of the review engine. Surfaces (web app, GitHub App, MCP server, CLI) import from here only.
 *
 * Importing this module has no side effects (no config is read and no SDK client is built until used), but it
 * pulls in the provider SDKs: server code only. Client components that need schemas or constants (e.g.
 * `LANGUAGE_IDS`, `MAX_CODE_LENGTH`) should import `@/core/review/schema` directly, and use `import type` for types.
 */

// Review engine
export {
  REVIEW_RESULT_FORMAT_NAME,
  REVIEW_STEP_ID,
  reviewCode,
  type ReviewCodeOptions,
  type ReviewOutcome,
  type ReviewResultWithIds,
} from "./review/review-code";
export { buildReviewSystemPrompt, buildReviewUserPrompt, neutraliseFenceTags } from "./review/prompt";

// Review schemas
export {
  FINDING_CATEGORIES,
  FindingSchema,
  FindingWithIdSchema,
  groupFindingsByCategory,
  LANGUAGE_IDS,
  MAX_CODE_LENGTH,
  ReviewInputSchema,
  ReviewResultSchema,
  SEVERITIES,
  type Finding,
  type FindingCategory,
  type FindingWithId,
  type LanguageId,
  type ReviewInput,
  type ReviewResult,
  type Severity,
} from "./review/schema";

// Providers
export { createProvider, type CreateProviderOptions } from "./llm";
export { createMockProvider, MOCK_MODEL, type MockProvider, type MockProviderOptions } from "./llm/mock";
export type {
  AssistantMessage,
  AssistantPart,
  ChatOptions,
  ChatRequest,
  ChatResponse,
  LLMProvider,
  Message,
  ProviderId,
  StopReason,
  StreamEvent,
  TokenUsage,
  ToolCall,
  ToolDef,
  UserMessage,
  UserPart,
} from "./llm/types";

// Configuration
export {
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_OPENAI_MODEL,
  DEFAULT_RATE_LIMIT_PER_DAY,
  getConfig,
  PROVIDER_IDS,
  type CoreConfig,
  type Env,
  type StoreConfig,
} from "./config";

// Store
export {
  createMemoryStore,
  createStore,
  createUpstashStore,
  getStore,
  resetStoreForTests,
  type KeyValueStore,
  type StoreKind,
} from "./store";

// Rate limiting
export {
  checkRateLimit,
  getClientIdentifier,
  RATE_LIMIT_TTL_SECONDS,
  rateLimitKey,
  recordUsage,
  type CheckRateLimitOptions,
  type RateLimitResult,
} from "./rate-limit";

// Errors
export {
  ConfigError,
  CoreError,
  formatIssues,
  InputError,
  OutputValidationError,
  ProviderError,
  toErrorInfo,
  type CoreErrorCode,
  type ErrorInfo,
  type ProviderErrorKind,
} from "./errors";

// Run events
export {
  createRunEmitter,
  RUN_EVENT_TYPES,
  RUN_EVENT_VERSION,
  RunEventSchema,
  STEP_KINDS,
  truncateText,
  type RunEmitter,
  type RunEvent,
  type RunEventInput,
  type RunEventOf,
  type RunEventSink,
  type RunEventType,
  type StepKind,
} from "./events";
