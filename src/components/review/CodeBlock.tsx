'use client';

import type { ReactNode } from 'react';

import CodeLines from '@/components/review/CodeLines';
import { HANGING_LINES } from '@/components/source/hanging-indent';
import { Button } from '@/components/ui/button';
import { CopiedStatus, CopyLabel } from '@/components/ui/copied';
import { useCopy } from '@/hooks/use-copy';
import { notify } from '@/lib/notify';
import { cn } from '@/lib/utils';

export interface CodeBlockProps {
  /** The exact text: what is shown and what "Copy code" copies. Untrusted, so it only ever renders as text. */
  code: string;
  /** Names the block for screen readers and heads it: "Suggested code, not applied", "Output". */
  label: string;
  /** `output` is for command output: no copy button, and a lower height before it scrolls. */
  variant?: 'code' | 'output';
  /** Keeps the label for screen readers only. */
  hideLabel?: boolean;
  /** Default true: long lines go on below, past their own indentation. Off, the block scrolls sideways. */
  wrap?: boolean;
  /** Highlighted nodes for the same text as `code`, once a highlighter is ready. */
  children?: ReactNode;
  className?: string;
}

/** A block of code or output on the clear plane. A long one scrolls inside itself and takes focus, for the keyboard. */
export default function CodeBlock({
  code,
  label,
  variant = 'code',
  hideLabel = false,
  wrap = true,
  children,
  className,
}: CodeBlockProps) {
  const { copied, copy } = useCopy();
  const copyable = variant === 'code';

  // A copy that worked says so on the button. One that did not needs a sentence, and the bar has no room for it.
  const copyCode = async () => {
    if (await copy(code)) return;
    void notify('error', 'Your browser blocked copying. Select the code and copy it by hand.');
  };

  return (
    <div className={cn('min-w-0 overflow-hidden rounded-md border border-border bg-surface-code', className)}>
      {(!hideLabel || copyable) && (
        <div
          className={cn(
            // On touch the bar is as tall as the button's touch area, which the block would cut off otherwise.
            'flex items-center justify-between gap-3 border-b border-border px-3 py-1.5 text-xs text-muted-foreground pointer-coarse:min-h-11',
            hideLabel && 'justify-end',
          )}
        >
          {!hideLabel && <span>{label}</span>}
          {copyable && (
            <Button type="button" variant="link" size="sm" onClick={() => void copyCode()}>
              <CopyLabel copied={copied}>Copy code</CopyLabel>
            </Button>
          )}
          {copyable && <CopiedStatus copied={copied}>Code copied</CopiedStatus>}
        </div>
      )}
      <pre
        tabIndex={0}
        role="group"
        aria-label={label}
        data-wrap={wrap ? 'on' : 'off'}
        className={cn(
          'scrollbar-thin overflow-auto px-3 py-2.5 font-mono text-code text-code-foreground outline-offset-[-2px]',
          HANGING_LINES,
          wrap ? '[overflow-wrap:anywhere] whitespace-pre-wrap' : 'whitespace-pre',
          variant === 'output' ? 'max-h-64' : 'max-h-128',
        )}
      >
        <code>{children ?? <CodeLines code={code} />}</code>
      </pre>
    </div>
  );
}
