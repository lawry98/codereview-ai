import type { ReactNode } from 'react';

import { HANGING_LINE, hangingIndent } from '@/components/source/hanging-indent';
import { splitLines } from '@/lib/split-lines';

/**
 * The lines of a code block, each a block of its own, so that a wrapped line goes on past its own indentation. The line
 * ends stay in the text: it reads and copies as it was. Untrusted text, only ever rendered as text.
 */
export default function CodeLines({
  code,
  renderLine = (line) => line,
}: {
  code: string;
  renderLine?: (line: string, index: number) => ReactNode;
}) {
  const lines = splitLines(code);
  return lines.map((line, index) => (
    <span key={index} style={hangingIndent(line)} className={HANGING_LINE}>
      {renderLine(line, index)}
      {/* An empty line needs a character to have a height; the last one's would add a line. */}
      {(index < lines.length - 1 || line === '') && '\n'}
    </span>
  ));
}
