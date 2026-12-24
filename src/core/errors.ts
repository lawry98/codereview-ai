/**
 * Typed errors thrown by the review engine. Every surface (web route, GitHub App, MCP server, CLI)
 * maps these to its own transport (HTTP status, exit code, `error` run event) instead of parsing messages.
 *
 * Messages are written for end users and must never contain secrets (API keys, tokens, BYOK values).
 */

/** Kinds of provider failure; adapters map SDK errors/HTTP statuses onto these (see ARCHITECTURE.md). */
export type ProviderErrorKind = "auth" | "rate_limit" | "overloaded" | "refusal" | "unknown";

/**
 * Kinds of code-source failure (GitHub and other `CodeSource`s). Sources map SDK errors/HTTP statuses onto these
 * (see ARCHITECTURE.md, "CodeSource and GitHub").
 */
export type SourceErrorKind =
  | "not_found"
  | "rate_limit"
  | "auth"
  | "too_large"
  | "binary"
  | "invalid_path"
  | "unavailable";

/** Stable, machine-readable error codes. Also used as the `code` of `error` run events. */
export type CoreErrorCode =
  | "config_error"
  | "input_error"
  | "output_validation_error"
  | `provider_${ProviderErrorKind}`
  | `source_${SourceErrorKind}`
  /** A model call was refused because it could exceed the eval budget (`EVAL_BUDGET_USD`, evals/budget.ts). */
  | "budget_exceeded"
  | "internal_error";

export interface CoreErrorOptions {
  cause?: unknown;
  retryable?: boolean;
}

/** Base class for every error the engine throws on purpose. */
export class CoreError extends Error {
  readonly code: CoreErrorCode;
  /** True when retrying the same request later may succeed (rate limits, overload). */
  readonly retryable: boolean;

  constructor(code: CoreErrorCode, message: string, options: CoreErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "CoreError";
    this.code = code;
    this.retryable = options.retryable ?? false;
  }
}

/** Invalid or incomplete configuration (e.g. `AI_PROVIDER=openai` without `OPENAI_API_KEY`). */
export class ConfigError extends CoreError {
  constructor(message: string, options: { cause?: unknown } = {}) {
    super("config_error", message, options);
    this.name = "ConfigError";
  }
}

/** The caller's input failed validation (empty code, unsupported language, too large...). */
export class InputError extends CoreError {
  /** Human-readable validation issues, e.g. `["code: Code cannot be empty"]`. */
  readonly issues: readonly string[];

  constructor(message: string, options: { issues?: readonly string[]; cause?: unknown } = {}) {
    super("input_error", message, { cause: options.cause });
    this.name = "InputError";
    this.issues = options.issues ?? [];
  }
}

const PROVIDER_ERROR_MESSAGES: Record<ProviderErrorKind, string> = {
  auth: "The AI provider rejected the credentials.",
  rate_limit: "The AI provider is rate limiting requests. Please try again shortly.",
  overloaded: "The AI provider is temporarily unavailable. Please try again shortly.",
  refusal: "The AI provider declined to complete this request.",
  unknown: "The AI provider returned an unexpected error.",
};

/** A call to an LLM provider failed. `retryable` defaults to true for `rate_limit` and `overloaded`. */
export class ProviderError extends CoreError {
  readonly kind: ProviderErrorKind;
  /** HTTP status from the provider, when there was one. */
  readonly status?: number;

  constructor(
    kind: ProviderErrorKind,
    message: string = PROVIDER_ERROR_MESSAGES[kind],
    options: CoreErrorOptions & { status?: number } = {},
  ) {
    super(`provider_${kind}`, message, {
      cause: options.cause,
      retryable: options.retryable ?? (kind === "rate_limit" || kind === "overloaded"),
    });
    this.name = "ProviderError";
    this.kind = kind;
    if (options.status !== undefined) this.status = options.status;
  }
}

const SOURCE_ERROR_MESSAGES: Record<SourceErrorKind, string> = {
  not_found:
    "The repository, pull request or file was not found. Private repositories need a GITHUB_TOKEN with access to them.",
  rate_limit: "The GitHub API rate limit was reached. Try again later, or set GITHUB_TOKEN to raise the limit.",
  auth: "GitHub rejected the credentials. Check that GITHUB_TOKEN is valid and can read this repository.",
  too_large: "The file is too large to read.",
  binary: "The file looks binary and cannot be read as text.",
  invalid_path: "The file path is not valid.",
  unavailable: "The code source is temporarily unavailable. Please try again shortly.",
};

/**
 * Reading code from a source (GitHub, memory, later demo/local) failed. `retryable` defaults to true only for
 * `rate_limit` and `unavailable`. Custom messages must stay generic: no tokens, URLs or response bodies.
 */
export class SourceError extends CoreError {
  readonly kind: SourceErrorKind;
  /** HTTP status from the source's API, when there was one. */
  readonly status?: number;

  constructor(
    kind: SourceErrorKind,
    message: string = SOURCE_ERROR_MESSAGES[kind],
    options: CoreErrorOptions & { status?: number } = {},
  ) {
    super(`source_${kind}`, message, {
      cause: options.cause,
      retryable: options.retryable ?? (kind === "rate_limit" || kind === "unavailable"),
    });
    this.name = "SourceError";
    this.kind = kind;
    if (options.status !== undefined) this.status = options.status;
  }
}

/** The model's output still failed schema validation after the repair retry. */
export class OutputValidationError extends CoreError {
  /** Validation issues from the last attempt. */
  readonly issues: readonly string[];
  /** Number of attempts made (including the repair retry). */
  readonly attempts: number;

  constructor(
    message: string,
    options: { issues?: readonly string[]; attempts?: number; cause?: unknown } = {},
  ) {
    super("output_validation_error", message, { cause: options.cause });
    this.name = "OutputValidationError";
    this.issues = options.issues ?? [];
    this.attempts = options.attempts ?? 1;
  }
}

/** Minimal structural view of a Zod issue, so this module stays independent of Zod's types. */
export interface IssueLike {
  readonly path: readonly PropertyKey[];
  readonly message: string;
}

/**
 * Formats validation issues as `"path.to.field: message"` lines (`"(root): message"` at the top level).
 * Used for `InputError.issues`, `OutputValidationError.issues` and the structured-output repair turn.
 * Zod issue messages describe the expectation, not the offending value, so no input is echoed.
 */
export function formatIssues(issues: readonly IssueLike[]): string[] {
  return issues.map((issue) => {
    const path = issue.path.map((part) => String(part)).join(".");
    return `${path || "(root)"}: ${issue.message}`;
  });
}

/** Payload shape of an `error` run event. */
export interface ErrorInfo {
  code: string;
  message: string;
  retryable: boolean;
}

/**
 * Converts any thrown value into a safe `{ code, message, retryable }` for `error` events and API bodies.
 * Unknown errors get a generic message so internal details (stack traces, SDK messages) never leak.
 */
export function toErrorInfo(error: unknown): ErrorInfo {
  if (error instanceof CoreError) {
    return { code: error.code, message: error.message, retryable: error.retryable };
  }
  return { code: "internal_error", message: "An unexpected error occurred.", retryable: false };
}
