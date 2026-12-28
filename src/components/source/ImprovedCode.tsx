'use client';

import { useMemo } from 'react';
import { Check, Copy } from 'lucide-react';
import { toast } from 'sonner';

import { STICKY_TOP } from '@/components/source/FileHeader';
import { IN_STICKY_BAR } from '@/components/source/layout-classes';
import LineCounts from '@/components/source/LineCounts';
import SourceCode from '@/components/source/SourceCode';
import { Button } from '@/components/ui/button';
import { useCopy } from '@/hooks/use-copy';
import { rewriteRows } from '@/lib/source-rows';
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
    if (await copy(improved)) toast.success('Improved code copied');
    else toast.error('Your browser blocked copying. Select the code and copy it by hand.');
  };

  return (
    <div data-improved-code className="@container/pane min-w-0 bg-surface-code">
      <div
        className={cn(
          'sticky z-5 flex min-h-11 items-center gap-3 border-b border-border bg-surface-code pr-3 pl-[calc(var(--gutter)+2px)] text-sm text-muted-foreground @max-[600px]/pane:pl-4',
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
        <Button type="button" variant="quiet" size="sm" className={cn('ml-auto', IN_STICKY_BAR)} onClick={() => void copyImproved()}>
          {copied ? <Check aria-hidden className="text-pass" /> : <Copy aria-hidden />}
          Copy improved code
        </Button>
      </div>
      <SourceCode source={source} language={language} label="Improved version" wrap={wrap} />
    </div>
  );
}
