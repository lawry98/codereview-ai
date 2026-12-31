const withoutCarriageReturn = (line: string) => (line.endsWith('\r') ? line.slice(0, -1) : line);

/** The lines of a text, numbered like the reviewer's own view of it (`\n` ends a line, a `\r` before it is dropped). */
export function splitLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.split('\n').map(withoutCarriageReturn);
  if (lines.at(-1) === '' && text.endsWith('\n')) lines.pop();
  return lines;
}
