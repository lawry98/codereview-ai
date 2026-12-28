'use client';

import Editor from 'react-simple-code-editor';
import { Highlight, themes } from 'prism-react-renderer';
import { MAX_CODE_LENGTH, SUPPORTED_LANGUAGES } from '@/types';

interface CodeEditorProps {
  value: string;
  onChange: (value: string) => void;
  language: string;
  placeholder?: string;
  maxLength?: number;
}

const EDITOR_FONT = 'var(--font-spline-mono), ui-monospace, SFMono-Regular, Menlo, monospace';

export default function CodeEditor({
  value,
  onChange,
  language,
  placeholder = '// Paste your code here...',
  maxLength = MAX_CODE_LENGTH,
}: CodeEditorProps) {
  const prismLang =
    SUPPORTED_LANGUAGES.find((lang) => lang.value === language)?.prismLang ?? 'javascript';

  const handleChange = (next: string) => {
    onChange(next.length > maxLength ? next.slice(0, maxLength) : next);
  };

  const highlight = (code: string) => (
    <Highlight theme={themes.vsDark} code={code} language={prismLang}>
      {({ tokens, getLineProps, getTokenProps }) => (
        <>
          {tokens.map((line, i) => (
            <div key={i} {...getLineProps({ line })}>
              {line.map((token, key) => (
                <span key={key} {...getTokenProps({ token })} />
              ))}
            </div>
          ))}
        </>
      )}
    </Highlight>
  );

  const lineCount = value.length === 0 ? 0 : value.split('\n').length;
  const characterCount = value.length;
  const isAtLimit = characterCount >= maxLength;
  const isNearLimit = characterCount > maxLength * 0.9;

  return (
    <div className="space-y-2">
      <div className="border border-border rounded-lg bg-[#1e1e1e] overflow-hidden focus-within:ring-2 focus-within:ring-primary/40 transition-shadow">
        <div className="h-[420px] overflow-auto custom-scrollbar">
          <Editor
            value={value}
            onValueChange={handleChange}
            highlight={highlight}
            placeholder={placeholder}
            padding={16}
            tabSize={2}
            insertSpaces
            textareaClassName="code-editor-textarea focus:outline-none"
            className="min-h-full text-sm text-[#d4d4d4]"
            style={{ fontFamily: EDITOR_FONT, lineHeight: 1.6 }}
            textareaId="code-input"
            aria-label="Code to review"
            spellCheck={false}
          />
        </div>
      </div>

      <div className="flex items-center justify-between text-xs text-muted-foreground px-1">
        <div className="flex items-center gap-4">
          <span>
            {lineCount} {lineCount === 1 ? 'line' : 'lines'}
          </span>
          <span className={isAtLimit ? 'text-red-500 font-medium' : isNearLimit ? 'text-amber-500' : ''}>
            {characterCount.toLocaleString()} / {maxLength.toLocaleString()} characters
          </span>
        </div>
        {isAtLimit && <span className="text-red-500 font-medium">Character limit reached</span>}
      </div>
    </div>
  );
}
