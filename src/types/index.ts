// Core analysis types
export interface AnalysisItem {
  severity: 'critical' | 'warning' | 'info';
  line: number | null;
  issue: string;
  suggestion: string;
  fixedCode: string | null;
}

export interface AnalysisResponse {
  summary: string;
  overallScore: number;
  categories: {
    bugs: AnalysisItem[];
    security: AnalysisItem[];
    performance: AnalysisItem[];
    bestPractices: AnalysisItem[];
    refactoring: AnalysisItem[];
  };
  improvedCode: string | null;
}

// API types
export interface AnalyzeRequest {
  code: string;
  language: SupportedLanguage;
}

export interface RateLimitInfo {
  remaining: number;
  limit: number;
}

export interface AnalyzeResponse extends AnalysisResponse {
  rateLimit: RateLimitInfo;
}

/** Maximum number of characters accepted for a single review. */
export const MAX_CODE_LENGTH = 10_000;

// UI types
export type SupportedLanguage =
  | 'javascript'
  | 'typescript'
  | 'python'
  | 'java'
  | 'cpp'
  | 'go'
  | 'rust'
  | 'csharp'
  | 'php'
  | 'ruby'
  | 'swift'
  | 'kotlin';

export interface LanguageOption {
  value: SupportedLanguage;
  label: string;
  prismLang: string;
}

export const SUPPORTED_LANGUAGES: LanguageOption[] = [
  { value: 'javascript', label: 'JavaScript', prismLang: 'javascript' },
  { value: 'typescript', label: 'TypeScript', prismLang: 'typescript' },
  { value: 'python', label: 'Python', prismLang: 'python' },
  { value: 'java', label: 'Java', prismLang: 'java' },
  { value: 'cpp', label: 'C++', prismLang: 'cpp' },
  { value: 'go', label: 'Go', prismLang: 'go' },
  { value: 'rust', label: 'Rust', prismLang: 'rust' },
  { value: 'csharp', label: 'C#', prismLang: 'csharp' },
  { value: 'php', label: 'PHP', prismLang: 'php' },
  { value: 'ruby', label: 'Ruby', prismLang: 'ruby' },
  { value: 'swift', label: 'Swift', prismLang: 'swift' },
  { value: 'kotlin', label: 'Kotlin', prismLang: 'kotlin' },
];
