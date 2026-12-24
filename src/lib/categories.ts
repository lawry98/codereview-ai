import type { FindingCategory } from '@/core/review/schema';

/**
 * Display names and icons for core's five finding categories, shared by the snippet results
 * (AnalysisResults) and the agent run timeline (RunTimeline). Type-only import: no SDK code.
 * `title` heads a category card; `label` names one finding's category inline.
 */
export const CATEGORY_CONFIG: Record<FindingCategory, { title: string; label: string; icon: string }> = {
  bug: { title: 'Bugs', label: 'Bug', icon: '🐛' },
  security: { title: 'Security', label: 'Security', icon: '🔒' },
  performance: { title: 'Performance', label: 'Performance', icon: '⚡' },
  best_practice: { title: 'Best Practices', label: 'Best practice', icon: '📝' },
  refactoring: { title: 'Refactoring', label: 'Refactoring', icon: '♻️' },
};
