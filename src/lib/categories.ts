import type { FindingCategory, Severity } from '@/core/review/schema';

/**
 * Display names of core's finding categories and severities, shared by every surface. A category is plain muted text everywhere:
 * no icon and no colour (colour belongs to severity). Type-only import: core's own lists of them come with the schema
 * library, which a page that only shows a review has no use for.
 * `title` names a group of findings; `label` names one finding's category inline.
 */
export const CATEGORY_CONFIG: Record<FindingCategory, { title: string; label: string }> = {
  bug: { title: 'Bugs', label: 'Bug' },
  security: { title: 'Security', label: 'Security' },
  performance: { title: 'Performance', label: 'Performance' },
  best_practice: { title: 'Best Practices', label: 'Best practice' },
  refactoring: { title: 'Refactoring', label: 'Refactoring' },
};

/** Core's `FINDING_CATEGORIES`. */
export const CATEGORIES = Object.keys(CATEGORY_CONFIG) as readonly FindingCategory[];

/** The inline name of a category, or the raw id for one this build does not know. */
export function categoryLabel(category: string): string {
  return Object.hasOwn(CATEGORY_CONFIG, category) ? CATEGORY_CONFIG[category as FindingCategory].label : category;
}

export const SEVERITY_LABELS: Readonly<Record<Severity, string>> = {
  critical: 'Critical',
  warning: 'Warning',
  info: 'Info',
};

/** Core's `SEVERITIES`, the worst first. */
export const SEVERITIES = Object.keys(SEVERITY_LABELS) as readonly Severity[];
