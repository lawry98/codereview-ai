'use client';

import { memo, useEffect, useRef, type ReactNode } from 'react';
import Editor from 'react-simple-code-editor';

import { useHighlight, type LineTokens } from '@/components/source/highlight';
import { MAX_CODE_LENGTH } from '@/core/review/schema';
import { pluralise } from '@/lib/format';
import { cn } from '@/lib/utils';
import { SUPPORTED_LANGUAGES, type SupportedLanguage } from '@/types';

/** DOM id of the text area, for its label and for moving focus to it. */
export const SNIPPET_EDITOR_ID = 'code-input';

/**
 * On a narrow screen most lines are longer than the field, and a text area cannot continue them at their own indentation
 * as the source pane does. So nothing wraps there: the code scrolls sideways and keeps its shape.
 */
const UNWRAPPED =
  'w-max min-w-full [&_pre]:whitespace-pre! [&_textarea]:whitespace-pre! [&_textarea]:placeholder-shown:whitespace-pre-wrap!';

export interface SnippetEditorProps {
  value: string;
  /** Text beyond `MAX_CODE_LENGTH` never arrives here; the form says so when the limit is reached. */
  onChange: (value: string) => void;
  language: SupportedLanguage;
  invalid?: boolean;
  /** Id of the message under the form, while there is one. */
  describedBy?: string;
  /** Ctrl+Enter, or Cmd+Enter: Review stands before the editor on wide screens, four stops back. */
  onSubmit: () => void;
  /** `pane` fills the source pane and grows with the page; `inline` sits in the form and scrolls inside itself. */
  layout: 'pane' | 'inline';
}

/**
 * The paste editor: the same gutter, line numbers and colours as the source pane that replaces it when the review
 * starts, so no line moves. Long lines wrap there, and scroll sideways in the narrow `inline` layout. Tab leaves the field instead of being caught by it.
 */
export default function SnippetEditor({
  value,
  onChange,
  language,
  invalid = false,
  describedBy,
  onSubmit,
  layout,
}: SnippetEditorProps) {
  const highlight = useHighlight();
  const languageLabel = SUPPORTED_LANGUAGES.find((option) => option.value === language)?.label ?? language;
  // A line end at the end of the text does not start another line of code.
  const lineCount = value === '' ? 0 : value.replace(/\n$/, '').split('\n').length;
  const rootRef = useRef<HTMLDivElement>(null);

  // The editor component has no way to pass these on to its text area.
  useEffect(() => {
    const area = rootRef.current?.querySelector('textarea');
    area?.setAttribute('aria-invalid', String(invalid));
    area?.setAttribute('aria-keyshortcuts', 'Control+Enter Meta+Enter');
    if (describedBy === undefined) area?.removeAttribute('aria-describedby');
    else area?.setAttribute('aria-describedby', describedBy);
  }, [invalid, describedBy]);

  const renderCode = (code: string): ReactNode => {
    const colours = highlight?.(code, language) ?? null;
    return code.split('\n').map((line, index) => <EditorLine key={index} text={line} tokens={colours?.[index] ?? null} />);
  };

  return (
    <div
      ref={rootRef}
      className={cn('min-w-0 bg-surface-code', layout === 'inline' && 'border-y border-border')}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.repeat) return;
        event.preventDefault();
        onSubmit();
      }}
    >
      <div
        className={cn(
          'flex h-(--panebar-h) items-center justify-between gap-4 border-b border-border bg-surface-code pr-(--pane-end) text-sm short:static',
          // In the pane it stands where the tab of the same name is during the review.
          layout === 'pane' ? 'sticky top-(--header-h) z-(--z-sticky) pl-(--gutter-mark)' : 'pl-5 max-md:pl-4',
        )}
      >
        <label htmlFor={SNIPPET_EDITOR_ID} className="font-semibold">
          Your code
        </label>
        <span className="text-muted-foreground">
          {lineCount > 0 && pluralise(lineCount, 'line')}
          {layout === 'pane' && (
            <span className="pointer-coarse:hidden">
              {lineCount > 0 && ', '}Ctrl+Enter {lineCount > 0 ? 'to review' : 'starts the review'}
            </span>
          )}
        </span>
      </div>
      <div
        className={cn(
          layout === 'inline' && [
            'scrollbar-thin max-h-[60dvh] scroll-pl-(--pane-text) overflow-auto',
            // The text area is as wide as its longest line: the ring stands around the part that is in view.
            'has-focus-visible:outline-2 has-focus-visible:outline-offset-[-2px] has-focus-visible:outline-ring',
          ],
        )}
      >
        <Editor
          value={value}
          onValueChange={(next) => onChange(next.slice(0, MAX_CODE_LENGTH))}
          highlight={renderCode}
          ignoreTabKey
          tabSize={2}
          insertSpaces
          padding={{ top: 8, right: 20, bottom: 24, left: 'calc(var(--gutter) + 2px)' }}
          placeholder={`Paste ${languageLabel} code here, up to ${MAX_CODE_LENGTH.toLocaleString('en-US')} characters.`}
          textareaId={SNIPPET_EDITOR_ID}
          textareaClassName={layout === 'inline' ? 'outline-none' : 'outline-offset-[-2px]'}
          preClassName="[counter-reset:line]"
          className={cn(
            layout === 'inline' && UNWRAPPED,
            'font-mono text-code text-code-foreground [tab-size:4] pointer-coarse:text-[1rem] pointer-coarse:leading-6',
            layout === 'pane' ? 'min-h-[calc(100dvh-var(--header-h)-var(--panebar-h))]' : 'min-h-64',
          )}
        />
      </div>
    </div>
  );
}

/**
 * One line under the transparent text area. It wraps exactly as the text area does, and its number is generated content
 * at its start, so both stay beside the text the visitor sees. A key press only renders the lines it changed.
 */
const EditorLine = memo(
  function EditorLine({ text, tokens }: { text: string; tokens: LineTokens | null }) {
    return (
      <div className="[counter-increment:line] before:absolute before:left-(--gutter-mark) before:w-(--gutter-num) before:pr-1.5 before:text-right before:text-xs before:leading-[inherit] before:font-normal before:text-line-number before:content-[counter(line)]">
        {text === ''
          ? '\n'
          : tokens === null
            ? text
            : tokens.map((token, index) => (
                <span key={index} className={token.className ?? undefined}>
                  {token.text}
                </span>
              ))}
      </div>
    );
  },
  (before, after) => before.text === after.text && sameTokens(before.tokens, after.tokens),
);

/** Equal text can still change colour: a comment that opens above it, for example. */
function sameTokens(a: LineTokens | null, b: LineTokens | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.length === b.length &&
    a.every((token, index) => token.text === b[index].text && token.className === b[index].className)
  );
}
