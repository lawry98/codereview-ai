/**
 * Public API of the review engine. Surfaces (web app, GitHub App, MCP server, CLI) import from here only:
 * `reviewCode` for a snippet, `reviewTarget` for a GitHub pull request or repository URL or a bundled demo example
 * (single-agent by default, `mode: "multi-agent"` opt-in, with an injected sandbox from `resolveSandbox`),
 * `reviewSource` for a source the surface built itself, and `buildRunReport` / `formatRunReportText` to report a run.
 *
 * The GitHub App (P5) defers each verified `pull_request` webhook to `handleAppReview`, which reviews through
 * `reviewSource` and posts one `COMMENT` review.
 *
 * Importing this module has no side effects (no config is read, no SDK client is built and no sandbox is detected
 * until used), but it pulls in the provider SDKs, Octokit, the GitHub App's `node:crypto` signing and the Node-only
 * sandbox adapters (`node:child_process` for Docker; the Vercel Sandbox SDK is only ever loaded lazily, when that
 * adapter is used): server code (Node runtime) only. Client components that need schemas or constants (e.g.
 * `LANGUAGE_IDS`, `MAX_CODE_LENGTH`, `RUN_STOP_REASONS`) should import the SDK-free modules directly
 * (`@/core/review/schema`, `@/core/review/title`, `@/core/events`, `@/core/source/types`, `@/core/source/reviewed`,
 * `@/core/agent/types`, `@/core/agent/specialists`, `@/core/agent/report`, `@/core/sandbox/types`,
 * `@/core/runs/recording`, `@/core/byok`, `@/core/runs/replay`, `@/core/evals/{published,schema,rules}`,
 * `@/core/llm/pricing`, `@/core/account/limits`, `@/core/patterns`, `@/core/runs/share-id`,
 * `@/core/review/category-labels`), and use `import type` for types.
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

// Review schemas and finding titles
export {
  FINDING_CATEGORIES,
  FindingSchema,
  FindingWithIdSchema,
  groupFindingsByCategory,
  LANGUAGE_IDS,
  MAX_CODE_LENGTH,
  ModelFindingSchema,
  ReviewInputSchema,
  ReviewResultSchema,
  SEVERITIES,
  toFinding,
  type Finding,
  type FindingCategory,
  type FindingWithId,
  type LanguageId,
  type ModelFinding,
  type ReviewInput,
  type ReviewResult,
  type Severity,
} from "./review/schema";
export { findingHeadline, MAX_FINDING_TITLE_CHARS, normaliseTitle, shortLine } from "./review/title";

// Agent review of a GitHub pull request or repository (P1) or a demo example (P2), in either review mode (P4), and of
// a source the surface built itself (P5 `reviewSource`). The local directory source (`source/local`, Node fs) is
// CLI-only and stays out of the barrel (P5-plan-01).
export {
  DEFAULT_REVIEW_MODE,
  INVALID_REVIEW_MODE_MESSAGE,
  parseReviewMode,
  parseReviewTargetInput,
  reviewSource,
  reviewTarget,
  ReviewTargetInputSchema,
  type ReviewSourceOptions,
  type ReviewSourceOutcome,
  type ReviewTargetInput,
  type ReviewTargetOptions,
  type ReviewTargetOutcome,
} from "./agent/review-target";
// The run report (P5): one shape for every surface, built from the event stream
export {
  buildRunReport,
  FAIL_ON_LEVELS,
  failsThreshold,
  formatRunReportText,
  INVALID_RUN_EVENTS_MESSAGE,
  isFailOn,
  RUN_NOT_FINISHED_MESSAGE,
  RUN_REPORT_VERSION,
  RunReportErrorSchema,
  RunReportSchema,
  SEVERITY_RANK,
  SIMULATED_REPORT_LINE,
  type BuildRunReportOptions,
  type FailOn,
  type RunReport,
  type RunReportError,
  type RunReportRunBy,
  type RunReportStatus,
} from "./agent/report";
export {
  AGENT_NUDGE_MESSAGE,
  runAgentLoop,
  runAgentReview,
  SOURCE_STEP_ID,
  type AgentClock,
  type RunAgentLoopOptions,
  type RunAgentReviewOptions,
} from "./agent/run-agent";
export {
  AGENT_LIMIT_NAMES,
  AGENT_TOOL_NAMES,
  DEFAULT_AGENT_LIMITS,
  HARD_AGENT_LIMITS,
  isAgentToolName,
  resolveAgentLimits,
  type AgentLimitName,
  type AgentLimits,
  type AgentLoopResult,
  type AgentOutcome,
  type AgentStopReason,
  type AgentToolName,
} from "./agent/types";
export {
  createFindingCollector,
  scoreFromFindings,
  type AddFindingResult,
  type FindingCollector,
  type FindingCollectorOptions,
} from "./agent/findings";
export {
  availableAgentTools,
  buildAgentSystemPrompt,
  buildAgentUserPrompt,
  type AgentSystemPromptOptions,
} from "./agent/prompt";

// Multi-agent review and verification (P4): specialists, run-limit split, merge, orchestrator
export {
  MERGE_STEP_ID,
  MERGE_STEP_LABEL,
  runMultiAgentReview,
  type MultiAgentOutcome,
  type MultiAgentVerdict,
  type RunMultiAgentReviewOptions,
} from "./agent/multi-agent";
export {
  isSpecialistId,
  MULTI_AGENT_SHARES,
  SPECIALIST_IDS,
  specialistById,
  SPECIALISTS,
  splitRunLimits,
  type RunLimitSplit,
  type Specialist,
  type SpecialistId,
} from "./agent/specialists";
export { mergeFindings, type MergeDuplicate, type MergeResult } from "./agent/merge";

// Sandbox proofs (P4): contracts, proof flow, adapters and detection. `resolveSandbox` never throws; tests reset its
// process-wide memo with `resetSandboxDetection`. The `npm run sandbox:check` command (`sandbox/check`) is
// script-only and stays out of the barrel.
export {
  DEFAULT_SANDBOX_LIMITS,
  GENERIC_SANDBOX_ERROR_MESSAGE,
  isSandboxError,
  SANDBOX_ERROR_KINDS,
  SANDBOX_ERROR_MESSAGES,
  SANDBOX_PROOF_STATUSES,
  SANDBOX_RUNTIMES,
  SandboxError,
  sandboxErrorMessage,
  sandboxProofStatus,
  type Sandbox,
  type SandboxAvailability,
  type SandboxCallOptions,
  type SandboxCommandResult,
  type SandboxCreateOptions,
  type SandboxErrorKind,
  type SandboxFile,
  type SandboxKind,
  type SandboxLanguage,
  type SandboxLimits,
  type SandboxProof,
  type SandboxProofStatus,
  type SandboxProvider,
  type SandboxRunOptions,
  type SandboxRuntime,
} from "./sandbox/types";
export {
  runSandboxProofs,
  selectProofCandidates,
  type ProofCandidate,
  type ProofTokenPool,
  type RunSandboxProofsOptions,
  type SandboxProofsResult,
} from "./sandbox/prove";
export { resetSandboxDetection, resolveSandbox, type SandboxDetectionDeps } from "./sandbox/detect";
export { createDockerSandboxProvider, type DockerSandboxProviderOptions } from "./sandbox/docker";
export { createVercelSandboxProvider, type VercelSandboxProviderOptions } from "./sandbox/vercel";

// Code sources (P1; demo target P2)
export { createSourceForTarget, type CreateSourceOptions } from "./source/resolve";
export {
  createDemoSource,
  DEMO_BASE_REF,
  DEMO_HEAD_REF,
  UNKNOWN_DEMO_MESSAGE,
  type CreateDemoSourceOptions,
} from "./demo/source";
export { createMemorySource, type MemorySourceOptions } from "./source/memory";
export { cachedSource } from "./source/cache";
export {
  CHANGED_FILE_STATUSES,
  DEMO_SLUG_PATTERN,
  DemoTargetSchema,
  GitHubTargetSchema,
  MAX_DEMO_SLUG_LENGTH,
  PATCH_TRUNCATED_MARKER,
  ReviewTargetSchema,
  SOURCE_KINDS,
  type ChangedFile,
  type ChangedFileStatus,
  type CodeSource,
  type DemoTarget,
  type FileContent,
  type GitHubPrTarget,
  type GitHubRepoTarget,
  type GitHubTarget,
  type ReviewTarget,
  type ReviewTargetKind,
  type SourceCallOptions,
  type SourceFile,
  type SourceInfo,
  type SourceKind,
} from "./source/types";
// The commit and the diff a review of a public GitHub target looked at; never part of the run events
export {
  buildReviewedSource,
  fitPatches,
  jsonByteLength,
  MAX_REVIEWED_FILES,
  MAX_REVIEWED_LIST_BYTES,
  MAX_REVIEWED_PATCH_CHARS,
  MAX_REVIEWED_SOURCE_BYTES,
  MAX_REVIEWED_TITLE_CHARS,
  observeReviewedSource,
  omitPatch,
  PATCH_OMISSIONS,
  ReviewedFileSchema,
  ReviewedSourceSchema,
  type PatchOmission,
  type ReviewedFile,
  type ReviewedSource,
} from "./source/reviewed";

// GitHub (P1)
export {
  formatTargetLabel,
  GITHUB_URL_ERROR_MESSAGE,
  MAX_GITHUB_URL_LENGTH,
  parseGitHubUrl,
  targetUrl,
} from "./github/url";
export { createGitHubClient, type GitHubClient, type GitHubClientOptions } from "./github/client";
export { createGitHubSource, type GitHubSourceOptions } from "./github/source";

// GitHub App (P5): webhook verification and parsing, installation tokens, the review builder and poster, and the
// orchestrator the webhook route defers to (`handleAppReview`, never throws).
export {
  MAX_WEBHOOK_BODY_BYTES,
  parseWebhookEvent,
  pullRequestLabel,
  pullRequestTarget,
  verifyWebhookSignature,
  WEBHOOK_REVIEW_ACTIONS,
  type PullRequestWebhookEvent,
  type WebhookEvent,
  type WebhookIgnoreReason,
  type WebhookReviewAction,
} from "./github/webhook";
export {
  APP_CREDENTIALS_REJECTED_MESSAGE,
  APP_ID_INVALID_MESSAGE,
  APP_JWT_BACKDATE_SECONDS,
  APP_JWT_LIFETIME_SECONDS,
  APP_NOT_INSTALLED_MESSAGE,
  APP_PRIVATE_KEY_INVALID_MESSAGE,
  APP_RATE_LIMIT_MESSAGE,
  APP_TOKEN_REQUEST_INVALID_MESSAGE,
  APP_TOKEN_RESPONSE_INVALID_MESSAGE,
  APP_TOKEN_TIMEOUT_MESSAGE,
  createAppJwt,
  createInstallationTokenProvider,
  INSTALLATION_TOKEN_PERMISSIONS,
  INSTALLATION_TOKEN_REFRESH_MARGIN_MS,
  INSTALLATION_TOKEN_TIMEOUT_MS,
  normalisePrivateKey,
  type AppJwtOptions,
  type InstallationTokenProvider,
  type InstallationTokenProviderOptions,
  type InstallationTokenRequestOptions,
} from "./github/app-auth";
export {
  buildPullRequestReview,
  commentableLines,
  FOLDED_HEADING,
  foldCommentsIntoBody,
  hasReviewMarker,
  INVALID_COMMIT_ID_MESSAGE,
  MAX_INLINE_COMMENTS,
  MAX_REVIEW_BODY_CHARS,
  OUTSIDE_DIFF_HEADING,
  OVERFLOW_HEADING,
  REVIEW_TITLE,
  reviewMarker,
  sanitizeMarkdown,
  SIMULATED_COMMENT_PREFIX,
  SIMULATED_REVIEW_BANNER,
  TRUNCATED_NOTE,
  type BuildPullRequestReviewOptions,
  type BuiltPullRequestReview,
  type DiffHunk,
  type PullRequestReviewComment,
  type PullRequestReviewPayload,
  type ReviewCommentInput,
} from "./github/review-comments";
export {
  BOT_LOGIN_PATTERN,
  MAX_REVIEW_LIST_PAGES,
  POST_REVIEW_AUTH_MESSAGE,
  POST_REVIEW_INVALID_MESSAGE,
  POST_REVIEW_NOT_FOUND_MESSAGE,
  POST_REVIEW_RATE_LIMIT_MESSAGE,
  POST_REVIEW_REJECTED_MESSAGE,
  POST_REVIEW_UNEXPECTED_RESPONSE_MESSAGE,
  postPullRequestReview,
  REVIEW_LIST_PAGE_SIZE,
  type PostPullRequestReviewOptions,
  type PostPullRequestReviewResult,
} from "./github/post-review";
export {
  APP_REVIEW_CLAIM_TTL_SECONDS,
  APP_REVIEW_EVENT_INVALID_MESSAGE,
  APP_REVIEW_QUOTA_TTL_SECONDS,
  APP_SLUG_RESPONSE_INVALID_MESSAGE,
  appReviewClaimKey,
  appReviewQuotaKey,
  handleAppReview,
  type AppReviewDeps,
  type AppReviewResult,
  type AppReviewSkipReason,
} from "./github/app-review";

// Untrusted-input fencing
export {
  escapeAttr,
  fenceUntrusted,
  neutraliseTag,
  UNTRUSTED_CODE_TAG,
  UNTRUSTED_CONTENT_TAG,
  type FenceAttrs,
} from "./untrusted";

// Providers
export { createProvider, type CreateProviderOptions } from "./llm";
export { createMockProvider, MOCK_MODEL, type MockProvider, type MockProviderOptions } from "./llm/mock";
export {
  ANY_MODEL,
  costUsd,
  getModelPrice,
  ModelPriceSchema,
  PRICE_TABLE,
  runCostUsd,
  type ModelPrice,
} from "./llm/pricing";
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
  accountsCredentials,
  accountsEnabled,
  accountsOrigin,
  accountsStatus,
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_DEMO_DAILY_LIMIT,
  DEFAULT_GITHUB_APP_DAILY_LIMIT,
  DEFAULT_GITHUB_APP_REVIEW_MODE,
  DEFAULT_OPENAI_MODEL,
  DEFAULT_RATE_LIMIT_PER_DAY,
  DEFAULT_SHARE_TTL_DAYS,
  getConfig,
  getSandboxConfig,
  GITHUB_APP_REQUIRED_VARS,
  githubAppStatus,
  reviewsAutomatically,
  MAX_SHARE_TTL_DAYS,
  MIN_DEMO_SIGNING_SECRET_LENGTH,
  MIN_MCP_AUTH_TOKEN_LENGTH,
  MIN_SESSION_SECRET_LENGTH,
  PROVIDER_IDS,
  resetAccountsWarningForTests,
  SANDBOX_PROVIDER_SETTINGS,
  secretValues,
  type AccountsConfig,
  type AccountsCredentials,
  type AccountsProblem,
  type AccountsStatus,
  type CoreConfig,
  type Env,
  type GithubAppConfig,
  type GithubAppStatus,
  type GithubAppVar,
  type McpConfig,
  type SandboxConfig,
  type SandboxProviderSetting,
  type StoreConfig,
} from "./config";

// Store
export {
  createMemoryStore,
  createStore,
  createUpstashStore,
  getStore,
  resetStoreForTests,
  type AccountStore,
  type KeyValueStore,
  type StoreKind,
} from "./store";

// Client identification (demo credits hash it for the per-IP cap)
export { getClientIdentifier } from "./rate-limit";

// Errors
export {
  ConfigError,
  CoreError,
  formatIssues,
  InputError,
  OutputValidationError,
  ProviderError,
  SourceError,
  toErrorInfo,
  type CoreErrorCode,
  type ErrorInfo,
  type ProviderErrorKind,
  type SourceErrorKind,
} from "./errors";

// Run recordings and secret redaction (P2)
export {
  createRunRecorder,
  MAX_RECORDING_BYTES,
  MAX_RECORDING_EVENTS,
  MAX_RECORDING_LABEL_LENGTH,
  MAX_RECORDING_MODEL_LENGTH,
  parseRecording,
  RECORDING_ID_PATTERN,
  recordingByteLength,
  RUN_RECORDING_VERSION,
  RunRecordingSchema,
  type RunRecorder,
  type RunRecording,
  type RunRecordingMeta,
} from "./runs/recording";
export {
  createRedactingSink,
  MIN_CUT_PREFIX_LENGTH,
  MIN_CUT_SECRET_LENGTH,
  MIN_SECRET_LENGTH,
  REDACTED,
  redactSecrets,
  redactText,
  sanitizeRecording,
  SECRET_PATTERNS,
  TRUNCATION_MARKER,
  type RedactOptions,
  type SanitizeRecordingOptions,
  type SecretList,
  type SecretPattern,
} from "./runs/sanitize";
export { redactPatch, redactReviewedSource } from "./runs/redact-patch";
export { recordRun, type RecordRunOptions } from "./runs/record";

// Share links and replay pacing (P2)
export {
  BUNDLED_RECORDING_PREFIX,
  createShareId,
  fitRecording,
  getRun,
  isShareId,
  loadRun,
  MEMORY_STORE_MAX_TTL_SECONDS,
  runKey,
  saveRun,
  SHARE_ID_BYTES,
  SHARE_ID_PATTERN,
  type GetRunOptions,
  type LoadRunOptions,
  type SaveRunOptions,
  type SaveRunResult,
} from "./runs/share";
export {
  clampReplaySpeed,
  DEFAULT_REPLAY_PACING,
  defaultReplaySleep,
  MAX_REPLAY_SPEED,
  MIN_REPLAY_SPEED,
  replayDelays,
  replayEvents,
  resolveReplayPacing,
  type ReplayableEvent,
  type ReplayOptions,
  type ReplayPacing,
  type ReplaySleep,
} from "./runs/replay";

// Demo credits and bring-your-own-key (P2)
export {
  consumeCredit,
  creditKeys,
  creditLimitsFromConfig,
  CREDITS_TTL_SECONDS,
  createVisitorId,
  getCreditStatus,
  hashClientIp,
  nextUtcMidnight,
  resolveSigningSecret,
  signVisitorId,
  utcDay,
  verifyVisitorCookie,
  VISITOR_ID_PATTERN,
  type ConsumeCreditResult,
  type CreditLimits,
  type CreditScope,
  type CreditStatus,
  type CreditSubject,
  type SigningSecret,
} from "./credits";
export {
  BYOK_INVALID_MESSAGE,
  BYOK_KEY_MAX_LENGTH,
  BYOK_KEY_MIN_LENGTH,
  BYOK_PROVIDERS,
  ByokSchema,
  parseByok,
  type Byok,
  type ByokProvider,
} from "./byok";

// Accounts: store keys, records and limits, and the way every write is made. What works on them comes from the four modules
// at the end, each with its own list of names.
export {
  ACCOUNT_ID_PATTERN,
  ACCOUNT_TTL_SECONDS,
  accountEpochKey,
  accountPreviewKey,
  accountRunsKey,
  accountSessionsKey,
  accountSettingsKey,
  accountTallyKey,
  accountTriageKey,
  commentField,
  FINDING_ID_PATTERN,
  INITIAL_EPOCH,
  parseTriageField,
  postedField,
  postLockKey,
  rateCounterKey,
  RECORD_ID_PATTERN,
  refreshLockKey,
  SESSION_HASH_PATTERN,
  sessionKey,
  sessionTokenKey,
  statusField,
  triageTtlSeconds,
  type TriageField,
} from "./account/keys";
export {
  HISTORY_DAYS,
  MAX_COMMENT_CHARS,
  MAX_COMMENTS_PER_RUN,
  MAX_HISTORY_ENTRIES,
  MAX_POST_BYTES,
  MAX_POST_FINDINGS,
  MAX_SESSIONS,
  SESSION_DAYS,
} from "./account/limits";
export {
  AccountIdSchema,
  AccountSettingsSchema,
  CommentFieldSchema,
  DEFAULT_ACCOUNT_SETTINGS,
  HistoryEntrySchema,
  LoginSchema,
  parseRecord,
  parseRecords,
  PostedFieldSchema,
  PostPreviewRecordSchema,
  SessionListEntrySchema,
  SessionRecordSchema,
  StatusFieldSchema,
  TallyFieldSchema,
  UserTokensSchema,
  type AccountSettings,
  type CommentField,
  type HistoryEntry,
  type PostedField,
  type PostPreviewRecord,
  type SessionListEntry,
  type SessionRecord,
  type StatusField,
  type TallyField,
  type UserTokens,
} from "./account/types";
export { commitWrite, type CommitSteps } from "./account/commit";
export * from "./account/security-api";
export * from "./account/data-api";
export * from "./account/posting-api";
export * from "./github/account-api";

// Demo examples (P2): the bundled catalog (server-only). The builder and fs reader are for scripts and tests only.
export { getBundledRecording, getDemoExample, isDemoSlug, listDemoExamples } from "./demo/catalog";
export {
  demoRecordingId,
  type AnswerKey,
  type DemoCatalog,
  type DemoExample,
  type DemoExampleMeta,
  type DemoExampleSummary,
  type NeutralZone,
  type PlantedBug,
} from "./demo/schema";

// Evals (P3; multi-agent verification stats P4): matching rules, results schemas, scoring, the budget guard, the suite
// runner and the published index. The case loader (`evals/cases`), the results files (`evals/results-fs`) and
// `npm run eval` (`evals/cli`) are Node-only (scripts and tests) and stay out of the barrel.
export {
  categoriesCompatible,
  COMPATIBLE_CATEGORY_PAIRS,
  LINE_TOLERANCE,
  MATCHING_RULE_VERSION,
} from "./evals/rules";
export {
  EVAL_CASE_ORIGINS,
  EVAL_CASE_STATUSES,
  EVAL_MODES,
  EVAL_RESULTS_VERSION,
  EVAL_SKIP_REASONS,
  EvalCaseVerificationSchema,
  evalConfigId,
  EvalResultsSchema,
  evalResultsId,
  EvalVerificationTotalsSchema,
  MAX_EVAL_ISSUE_CHARS,
  parseEvalResults,
  PUBLISHED_EVAL_INDEX_VERSION,
  PublishedEvalIndexSchema,
  PublishedEvalResultsSchema,
  SuiteSummarySchema,
  type EvalCaseOrigin,
  type EvalCaseResult,
  type EvalCaseStatus,
  type EvalCaseVerification,
  type EvalConfig,
  type EvalExpectedBug,
  type EvalFinding,
  type EvalGroupRecall,
  type EvalMatch,
  type EvalMode,
  type EvalResults,
  type EvalSkipReason,
  type EvalTotals,
  type EvalVerificationTotals,
  type PublishedEvalIndex,
  type PublishedEvalResults,
  type SuiteSummary,
} from "./evals/schema";
export {
  aggregateResults,
  scoreCase,
  scoreVerification,
  type AggregatedResults,
  type AggregateOptions,
  type CaseScore,
  type ScoringKey,
  type VerificationCounts,
} from "./evals/match";
export {
  BUDGET_EXCEEDED_MESSAGE,
  BudgetExceededError,
  createBudgetedProvider,
  DEFAULT_EVAL_BUDGET_USD,
  EVAL_BUDGET_ENV_VAR,
  isBudgetExceededError,
  parseEvalBudgetUsd,
  type BudgetedProvider,
  type BudgetOptions,
} from "./evals/budget";
export {
  evalRunId,
  runEvalCase,
  runEvalSuite,
  type EvalCaseRun,
  type EvalCaseVerificationRun,
  type RunEvalCaseOptions,
  type RunEvalSuiteOptions,
} from "./evals/run";
export { getPublishedEvals } from "./evals/published";

// Run events
export {
  createRunEmitter,
  DONE_SANDBOX_VALUES,
  isTerminalEvent,
  REVIEW_MODES,
  RUN_EVENT_TYPES,
  RUN_EVENT_VERSION,
  RUN_STOP_REASONS,
  RunEventSchema,
  SANDBOX_KINDS,
  STEP_KINDS,
  truncateText,
  type DoneSandbox,
  type ReviewMode,
  type RunEmitter,
  type RunEvent,
  type RunEventInput,
  type RunEventOf,
  type RunEventSink,
  type RunEventType,
  type RunStopReason,
  type StepKind,
  type TerminalEventType,
} from "./events";
