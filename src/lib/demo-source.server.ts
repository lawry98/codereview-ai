/**
 * Reads one demo example's source from the bundled catalog. Server only: it imports the `@/core` barrel, which holds
 * every example's answer key. Used by `GET /api/demo/examples/[slug]` and by the `/r/demo-*` page.
 *
 * Every field is copied by name, so a field added to the catalog later cannot reach the browser by accident.
 */
import { getDemoExample } from '@/core';
import type { DemoSourceBody, DemoSourceFile } from '@/lib/demo-source';

/** The files and diff of the example `slug`, or null when there is no such example. */
export function getDemoSource(slug: string): DemoSourceBody | null {
  const example = getDemoExample(slug);
  if (example === null) return null;

  const files = new Map<string, DemoSourceFile>();
  for (const [path, head] of Object.entries(example.files)) {
    files.set(path, { path, previousPath: null, status: 'unchanged', additions: 0, deletions: 0, patch: null, head });
  }
  for (const { path, previousPath, status, additions, deletions, patch } of example.changedFiles) {
    files.set(path, {
      path,
      previousPath,
      status,
      additions,
      deletions,
      patch,
      head: status === 'removed' ? null : (files.get(path)?.head ?? null),
    });
  }

  return {
    slug: example.slug,
    pr: { title: example.pr.title, description: example.pr.description },
    files: [...files.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
  };
}
