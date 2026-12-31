import type { CSSProperties } from 'react';

const TAB = 4;
/** Deep code would leave no room for its own continuation on a phone. */
const MAX_HANG = 12;

/**
 * Where a wrapped line goes on: two characters past the line's own indentation, so it never reads as less nested than
 * it is. Lines with tabs hang by a multiple of the tab size, because tab stops count from there.
 *
 * It sets `--hang` for `HANGING_LINE`. A line that is not indented gets nothing: the container holds the default.
 */
export function hangingIndent(text: string): CSSProperties | undefined {
  let columns = 0;
  for (const character of text) {
    if (character === ' ') columns += 1;
    else if (character === '\t') columns += TAB - (columns % TAB);
    else break;
  }
  const hang = text.includes('\t') ? (Math.floor(columns / TAB) + 1) * TAB : columns + 2;
  return hang === 2 ? undefined : ({ '--hang': `${Math.min(hang, MAX_HANG)}ch` } as CSSProperties);
}

/** For the element around the lines: the default hang, and tab stops of the size that `hangingIndent` counts with. */
export const HANGING_LINES = '[--hang:2ch] [tab-size:4]';
/** For one line, a block of its own. */
export const HANGING_LINE = 'block pl-(--hang) [text-indent:calc(var(--hang)*-1)]';
