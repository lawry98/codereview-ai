'use client';

import { Fragment, useMemo } from 'react';

import { renderLine, useHighlight, type CodeLanguage } from '@/components/source/highlight';
import { splitLines } from '@/lib/source-rows';

/** Code for the inside of a `<code>`: coloured once the grammars are loaded, the plain text until then. */
export default function HighlightedCode({ code, language }: { code: string; language: CodeLanguage | null }) {
  const highlight = useHighlight();
  const lines = useMemo(() => splitLines(code), [code]);
  const tokens = useMemo(() => highlight?.(lines.join('\n'), language) ?? null, [highlight, language, lines]);
  return lines.map((line, index) => (
    <Fragment key={index}>
      {index > 0 && '\n'}
      {renderLine(line, tokens?.[index] ?? null)}
    </Fragment>
  ));
}
