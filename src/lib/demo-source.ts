/**
 * The source of a bundled demo example as the browser gets it: the pull request's text, every file at the head
 * revision and the diff of the changed ones. It is what a reviewer sees, and never the answer key.
 *
 * Client-safe: types and the schema only. The server reads the catalog in `lib/demo-source.server.ts`; the browser
 * gets the same body from `GET demoSourceEndpoint(slug)` and validates it with `DemoSourceBodySchema`. File contents
 * are untrusted code under review: render them as plain text.
 */
import { z } from 'zod';

import { CHANGED_FILE_STATUSES, type ChangedFileStatus } from '@/core/source/types';

export interface DemoSourceFile {
  path: string;
  /** Path before a rename; null otherwise. */
  previousPath: string | null;
  status: ChangedFileStatus | 'unchanged';
  additions: number;
  deletions: number;
  /** Unified diff hunks; null for unchanged files. */
  patch: string | null;
  /** Full text at the head revision; null for removed files. */
  head: string | null;
}

export interface DemoSourceBody {
  slug: string;
  pr: { title: string; description: string };
  /** Every file of the example, sorted by path. */
  files: DemoSourceFile[];
}

const count = z.number().int().nonnegative();

const DemoSourceFileSchema = z.strictObject({
  path: z.string().min(1),
  previousPath: z.string().min(1).nullable(),
  status: z.enum([...CHANGED_FILE_STATUSES, 'unchanged']),
  additions: count,
  deletions: count,
  patch: z.string().nullable(),
  head: z.string().nullable(),
}) satisfies z.ZodType<DemoSourceFile>;

/** Strict, so a field that should not be there (an answer key, say) fails instead of passing through unnoticed. */
export const DemoSourceBodySchema = z.strictObject({
  slug: z.string().min(1),
  pr: z.strictObject({ title: z.string(), description: z.string() }),
  files: z.array(DemoSourceFileSchema),
}) satisfies z.ZodType<DemoSourceBody>;
