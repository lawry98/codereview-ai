/**
 * Web-app types. Review data shapes and limits come from the review engine in `src/core/`; only UI-specific
 * metadata (language labels, Prism grammar names) lives here.
 *
 * This module is imported by client components of every page, so all of core is `import type` here: the `@/core` barrel
 * pulls in the provider SDKs, and `@/core/review/schema` the schema library.
 */
import type { Byok, ProviderId, ReviewResultWithIds, TokenUsage } from '@/core';
import type { FindingWithId, LanguageId } from '@/core/review/schema';

// Core analysis types

/** One validated finding as the web UI receives it (flat, with its run-unique id). */
export type AnalysisFinding = FindingWithId;

/** A review result as returned by `POST /api/analyze` (without the rate-limit info). */
export type AnalysisResponse = ReviewResultWithIds & {
  /** True when the result comes from the Mock provider; the UI must label it "Simulated". */
  simulated: boolean;
  provider: ProviderId;
  /** Model that served the review. */
  model: string;
};

// API types
export interface AnalyzeRequest {
  code: string;
  language: SupportedLanguage;
  /** The visitor's own provider key for this request only (skips demo credits); never stored client-side. */
  byok?: Byok;
}

export interface RateLimitInfo {
  remaining: number;
  limit: number;
}

export interface AnalyzeResponse extends AnalysisResponse {
  /** Demo credits left today after this review; absent for BYOK reviews, which are not capped. */
  rateLimit?: RateLimitInfo;
  /** Tokens of every provider call for this review. */
  usage?: TokenUsage;
  /** What they cost in USD at list price; absent when that is not known, and for simulated reviews. */
  costUsd?: number;
}

// UI types
export type SupportedLanguage = LanguageId;

export interface LanguageOption {
  value: SupportedLanguage;
  label: string;
  prismLang: string;
}

/** UI labels per language id, in core's order. Typed as a full record so a language added in core cannot be missed here. */
const LANGUAGE_META: Record<SupportedLanguage, Omit<LanguageOption, 'value'>> = {
  javascript: { label: 'JavaScript', prismLang: 'javascript' },
  typescript: { label: 'TypeScript', prismLang: 'typescript' },
  python: { label: 'Python', prismLang: 'python' },
  java: { label: 'Java', prismLang: 'java' },
  cpp: { label: 'C++', prismLang: 'cpp' },
  go: { label: 'Go', prismLang: 'go' },
  rust: { label: 'Rust', prismLang: 'rust' },
  csharp: { label: 'C#', prismLang: 'csharp' },
  php: { label: 'PHP', prismLang: 'php' },
  ruby: { label: 'Ruby', prismLang: 'ruby' },
  swift: { label: 'Swift', prismLang: 'swift' },
  kotlin: { label: 'Kotlin', prismLang: 'kotlin' },
};

/** Languages in core's order (`LANGUAGE_IDS`), with their UI labels. */
export const SUPPORTED_LANGUAGES: LanguageOption[] = (Object.keys(LANGUAGE_META) as SupportedLanguage[]).map((value) => ({
  value,
  ...LANGUAGE_META[value],
}));
