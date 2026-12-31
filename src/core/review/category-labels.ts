/**
 * What people read for a category, in one line of text. No imports at runtime (not even zod), so any client component may
 * import it directly (`@/core/review/category-labels`). What programs read, and the App's own comments, keep the ids.
 */
import type { FindingCategory } from "./schema";

export const CATEGORY_LABELS: Readonly<Record<FindingCategory, string>> = {
  bug: "Bug",
  security: "Security",
  performance: "Performance",
  best_practice: "Best practice",
  refactoring: "Refactoring",
};
