/**
 * One file as the source pane draws it. A demo gives the whole text and the diff; a pull request on GitHub gives only the
 * diff, and sometimes only its start or the reason why there is none.
 *
 * Types only, so every page may import it.
 */
import type { PatchOmission } from '@/core/source/reviewed';
import type { DemoSourceFile } from '@/lib/demo-source';

export type SourceFile = DemoSourceFile & {
  /** Why there is no patch. Null or absent: there is one, or the file did not change. */
  omitted?: PatchOmission | null;
  /** The patch is only the start of the diff. */
  truncated?: boolean;
};
