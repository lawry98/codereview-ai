'use client';

import { useMemo } from 'react';
import { Copy } from 'lucide-react';

import { STICKY_TOP } from '@/components/source/FileHeader';
import LineCounts from '@/components/source/LineCounts';
import SourceCode from '@/components/source/SourceCode';
import { Button } from '@/components/ui/button';
import { CopiedStatus, CopyLabel } from '@/components/ui/copied';
import { useCopy } from '@/hooks/use-copy';
import { rewriteRows } from '@/lib/changed-words';
import { notify } from '@/lib/notify';
import { cn } from '@/lib/utils';
import type { SupportedLanguage } from '@/types';

export interface ImprovedCodeProps {
  /** The code as it was submitted. */
  original: string;
  improved: string;
  language: SupportedLanguage;
  /** Default true. */
  wrap?: boolean;
}

/** The reviewer's rewrite of a snippet, as a diff against the code that was submitted. */
export default function ImprovedCode({ original, improved, language, wrap = true }: ImprovedCodeProps) {
  const { copied, copy } = useCopy();
  const source = useMemo(() => rewriteRows(original, improved), [original, improved]);
  const added = source.rows.filter((row) => row.type === 'add').length;
  const removed = source.rows.filter((row) => row.type === 'del').length;

  const copyImproved = async () => {
    if (await copy(improved)) return;
    void notify('error', 'Your browser blocked copying. Select the code and copy it by hand.');
  };

  return (
    <div data-improved-code className="@container/pane min-w-0 bg-surface-code">
      <div
        className={cn(
          'z-5 flex min-h-11 items-center gap-3 border-b border-border bg-surface-code pr-3 pl-(--pane-text) text-sm text-muted-foreground @max-[600px]/pane:pl-4',
          STICKY_TOP,
        )}
      >
        <p className="relative">
          {added + removed === 0 ? (
            'The improved version is the same as your code.'
          ) : (
            <>
              <LineCounts added={added} removed={removed} /> <span className="@max-[480px]/pane:sr-only">compared with your code</span>
            </>
          )}
        </p>
        <Button type="button" variant="quiet" size="sm" className="ml-auto" onClick={() => void copyImproved()}>
          <Copy aria-hidden />
          <CopyLabel copied={copied}>Copy improved code</CopyLabel>
        </Button>
        <CopiedStatus copied={copied}>Improved code copied</CopiedStatus>
      </div>
      <SourceCode source={source} language={language} label="Improved version" wrap={wrap} />
    </div>
  );
}
