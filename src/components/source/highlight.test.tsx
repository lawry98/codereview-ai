// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { languageOfPath, loadHighlight, MAX_LINE_CHARS, renderLine, type CodeLanguage } from '@/components/source/highlight';
import { SUPPORTED_LANGUAGES } from '@/types';

const highlight = await loadHighlight();
/** The class of the first piece that holds `text`. */
const classOf = (code: string, language: CodeLanguage, text: string) =>
  highlight(code, language)!.flat().find((token) => token.text.includes(text))?.className;

describe('highlight', () => {
  it('gives back exactly the text it was given, line by line, in every language', () => {
    const code = 'fn f(x) {\n\treturn "a\\"b" + 1; // <b>\n}\n\n/* open\nstill */ `t${x}`';
    for (const { value } of SUPPORTED_LANGUAGES) {
      const lines = highlight(code, value);
      if (value === 'ruby') expect(lines).toBeNull();
      else expect(lines!.map((line) => line.map((token) => token.text).join('')), value).toEqual(code.split('\n'));
    }
  });

  it('keeps a comment or a string that goes over several lines in its colour', () => {
    const lines = highlight('/* one\ntwo */\nx', 'javascript')!;
    expect(lines[1]).toEqual([{ text: 'two */', className: 'text-code-comment' }]);
    expect(lines[2]).toEqual([{ text: 'x', className: null }]);
    expect(classOf('/** The id. */', 'javascript', 'The id')).toBe('text-code-comment');
  });

  it('shows what a template puts into a string as code', () => {
    const query = '`WHERE name = ${term}`';
    expect(classOf(query, 'typescript', 'WHERE')).toBe('text-code-string');
    expect(classOf(query, 'typescript', 'term')).toBeNull();
  });

  it('knows the keywords of the languages without a grammar of their own', () => {
    expect(classOf('private final int x;', 'java', 'private')).toContain('text-code-keyword');
    expect(classOf('foreach (var a in b) {}', 'csharp', 'foreach')).toContain('text-code-keyword');
    expect(classOf('echo $x; # note', 'php', '# note')).toBe('text-code-comment');
  });

  it('reads comparisons as code and tags as tags', () => {
    expect(classOf('if (a <b && c> d) {}', 'javascript', 'b')).toBeNull();
    expect(classOf('const x = <p>hi</p>;', 'javascript', 'p')).toContain('text-code-keyword');
  });

  it('leaves unknown languages, huge texts and minified lines plain', () => {
    expect(highlight('x', null)).toBeNull();
    expect(highlight('x;\n'.repeat(100_000), 'javascript')).toBeNull();
    expect(highlight('x'.repeat(6_000), 'javascript')).toBeNull();
  });
});

describe('languageOfPath', () => {
  it('goes by the extension', () => {
    expect(languageOfPath('src/App.TSX')).toBe('tsx');
    expect(languageOfPath('go.mod')).toBeNull();
    expect(languageOfPath('Dockerfile')).toBeNull();
    expect(languageOfPath('a.constructor')).toBeNull();
  });
});

describe('renderLine', () => {
  const html = (node: React.ReactNode) => render(<code>{node}</code>).container.querySelector('code')!;

  it('puts changed words in one colour over the tokens they cross', () => {
    const text = 'const a = "b";';
    const code = html(renderLine(text, highlight(text, 'javascript')![0], [{ start: 8, end: 13 }], { tag: 'ins', className: 'bg-diff-add-word' }));
    expect(code.textContent).toBe(text);
    const word = code.querySelector('ins.bg-diff-add-word')!;
    expect(word.textContent).toBe('= "b"');
    expect(word).toHaveClass('text-code-foreground');
    expect(word.children).toHaveLength(0);
  });

  it('renders markup as text and cuts an endless line', () => {
    expect(html(renderLine('<img src=x onerror=alert(1)>')).querySelector('img')).toBeNull();
    expect(html(renderLine('x'.repeat(5_000), [{ text: 'x'.repeat(5_000), className: null }])).textContent).toHaveLength(MAX_LINE_CHARS);
  });
});
