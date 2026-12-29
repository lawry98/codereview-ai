'use client';

import { useMemo } from 'react';

import CodeLines from '@/components/review/CodeLines';
import { renderLine, useHighlight, type CodeLanguage } from '@/components/source/highlight';
import { splitLines } from '@/lib/split-lines';

/** Code for the inside of a `<code>`: coloured once the grammars are loaded, the plain text until then. */
export default function HighlightedCode({ code, language }: { code: string; language: CodeLanguage | null }) {
  const highlight = useHighlight();
  const tokens = useMemo(() => highlight?.(splitLines(code).join('\n'), language) ?? null, [highlight, language, code]);
  return <CodeLines code={code} renderLine={(line, index) => renderLine(line, tokens?.[index] ?? null)} />;
}
