'use client';

import type { ReactNode } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { useCopy } from '@/hooks/use-copy';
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
  /** Highlighted nodes for the same text as `code`, once a highlighter is ready. */
  children?: ReactNode;
  className?: string;
}

/** A block of code or output on the clear plane. It scrolls inside itself and takes focus, so the keyboard can scroll it. */
export default function CodeBlock({
  code,
  label,
  variant = 'code',
  hideLabel = false,
  children,
  className,
}: CodeBlockProps) {
  const { copy } = useCopy();
  const copyable = variant === 'code';

  const copyCode = async () => {
    if (await copy(code)) toast.success('Code copied');
    else toast.error('Your browser blocked copying. Select the code and copy it by hand.');
  };

  return (
    <div className={cn('min-w-0 overflow-hidden rounded-md border border-border bg-surface-code', className)}>
      {(!hideLabel || copyable) && (
        <div
          className={cn(
            'flex items-center justify-between gap-3 border-b border-border px-3 py-1.5 text-xs text-muted-foreground',
            hideLabel && 'justify-end',
          )}
        >
          {!hideLabel && <span>{label}</span>}
          {copyable && (
            <Button type="button" variant="link" size="sm" onClick={() => void copyCode()}>
              Copy code
            </Button>
          )}
        </div>
      )}
      <pre
        tabIndex={0}
        role="group"
        aria-label={label}
        className={cn(
          'scrollbar-thin overflow-auto px-3 py-2.5 font-mono text-code text-code-foreground outline-offset-[-2px] [tab-size:4]',
          variant === 'output' ? 'max-h-64' : 'max-h-128',
        )}
      >
        <code>{children ?? code}</code>
      </pre>
    </div>
  );
}
