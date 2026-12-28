'use client';

import { useSyncExternalStore, type ReactNode } from 'react';
import type { Prism as PrismInstance } from 'prism-react-renderer';

import type { TextRange } from '@/lib/source-rows';
import { cn } from '@/lib/utils';
import type { SupportedLanguage } from '@/types';

/**
 * Syntax colours from the token set, for every code surface. The grammars come in their own chunk (`useHighlight`);
 * until they are there the same text shows in one colour, with the same size, so nothing moves.
 *
 * Code is untrusted: a highlighter only decides the class of a piece of text, and every piece renders as React text.
 */

/** A piece of a line; `className` is null for the plain code colour. */
export interface CodeToken {
  text: string;
  className: string | null;
}
/** The pieces of one line, without its line end. */
export type LineTokens = readonly CodeToken[];

/** Splits code into coloured lines. Null when the language has no grammar here or the code is too large to colour. */
export type Highlight = (code: string, language: CodeLanguage | null) => readonly LineTokens[] | null;

/** A language of the snippet editor, or one that only occurs in files. */
export type CodeLanguage = SupportedLanguage | 'jsx' | 'tsx' | 'c' | 'css' | 'json' | 'markdown' | 'markup' | 'sql' | 'yaml';

/* ---- Languages ---------------------------------------------------------------------------------------------------- */

const EXTENSIONS: Readonly<Record<string, CodeLanguage>> = {
  js: 'javascript', cjs: 'javascript', mjs: 'javascript', jsx: 'jsx',
  ts: 'typescript', cts: 'typescript', mts: 'typescript', tsx: 'tsx',
  py: 'python', pyi: 'python', java: 'java', go: 'go', rs: 'rust', cs: 'csharp', php: 'php', rb: 'ruby',
  swift: 'swift', kt: 'kotlin', kts: 'kotlin',
  c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hh: 'cpp', hpp: 'cpp',
  css: 'css', json: 'json', md: 'markdown', sql: 'sql', yaml: 'yaml', yml: 'yaml',
  html: 'markup', svg: 'markup', xml: 'markup',
};

/** The language of a file by its extension; null when it is not one of these. */
export function languageOfPath(path: string): CodeLanguage | null {
  const extension = /\.([A-Za-z0-9]+)$/.exec(path)?.[1].toLowerCase();
  return extension !== undefined && Object.hasOwn(EXTENSIONS, extension) ? EXTENSIONS[extension] : null;
}

/** Grammars that are missing here. Java, C# and PHP share the C-like one with their own keywords; Ruby stays plain. */
const KEYWORDS = {
  java: 'abstract|assert|boolean|break|byte|case|catch|char|class|const|continue|default|do|double|else|enum|extends|final|finally|float|for|if|implements|import|instanceof|int|interface|long|native|new|null|package|permits|private|protected|public|record|return|sealed|short|static|strictfp|super|switch|synchronized|this|throw|throws|transient|try|var|void|volatile|while|yield',
  csharp: 'abstract|as|async|await|base|bool|break|byte|case|catch|char|checked|class|const|continue|decimal|default|delegate|do|double|else|enum|event|explicit|extern|finally|fixed|float|for|foreach|get|if|implicit|in|int|interface|internal|is|lock|long|namespace|new|null|object|operator|out|override|params|private|protected|public|readonly|record|ref|required|return|sbyte|sealed|set|short|sizeof|stackalloc|static|string|struct|switch|this|throw|try|typeof|uint|ulong|unchecked|unsafe|ushort|using|var|virtual|void|volatile|when|where|while|yield',
  php: 'abstract|and|array|as|break|callable|case|catch|class|clone|const|continue|declare|default|do|echo|else|elseif|empty|enum|extends|final|finally|fn|for|foreach|function|global|if|implements|include|include_once|instanceof|insteadof|interface|isset|list|match|namespace|new|null|or|print|private|protected|public|readonly|require|require_once|return|static|switch|throw|trait|try|unset|use|var|while|xor|yield',
} as const;

function grammarOf(prism: typeof PrismInstance, language: CodeLanguage, code: string) {
  switch (language) {
    case 'java':
    case 'csharp':
    case 'php': {
      const id = `${language}-like`;
      prism.languages[id] ??= prism.languages.extend('clike', {
        keyword: new RegExp(`\\b(?:${KEYWORDS[language]})\\b`),
        ...(language === 'php' ? { comment: /\/\*[\s\S]*?(?:\*\/|$)|(?:\/\/|#(?!\[)).*/ } : { annotation: /@\w+/ }),
      });
      return prism.languages[id];
    }
    // The JSX grammars read some comparisons and type arguments as tags, so they are only used where there are tags.
    case 'javascript':
    case 'typescript': {
      const hasTags = /<\/[A-Za-z>]|\/>/.test(code);
      return prism.languages[hasTags ? (language === 'javascript' ? 'jsx' : 'tsx') : language];
    }
    default:
      return prism.languages[language];
  }
}

/* ---- Colours ------------------------------------------------------------------------------------------------------ */

const KEYWORD = 'font-medium text-code-keyword';
const STRING = 'text-code-string';
const NUMBER = 'text-code-number';
const COMMENT = 'text-code-comment';
const FUNCTION = 'text-code-function';
const PUNCTUATION = 'text-code-punctuation';

/** Prism's token types to the six code colours. Null goes back to the plain colour inside a coloured token. */
const TOKEN_CLASSES: Readonly<Record<string, string | null>> = {
  keyword: KEYWORD, atrule: KEYWORD, directive: KEYWORD, important: KEYWORD, rule: KEYWORD, selector: KEYWORD,
  tag: KEYWORD, title: KEYWORD,
  string: STRING, char: STRING, 'attr-value': STRING, regex: STRING, 'template-string': STRING,
  'string-interpolation': STRING, 'triple-quoted-string': STRING, url: STRING, 'code-snippet': STRING,
  number: NUMBER, boolean: NUMBER, constant: null,
  comment: COMMENT, prolog: COMMENT, doctype: COMMENT, cdata: COMMENT,
  function: FUNCTION, method: FUNCTION, 'function-variable': FUNCTION, 'class-name': FUNCTION, builtin: FUNCTION, decorator: FUNCTION,
  annotation: FUNCTION, attribute: FUNCTION, 'attr-name': FUNCTION, macro: FUNCTION, property: FUNCTION, key: FUNCTION,
  punctuation: PUNCTUATION, operator: PUNCTUATION, arrow: PUNCTUATION, 'interpolation-punctuation': PUNCTUATION,
  // What a template puts into a string is code again: in a query that is the part to look at.
  interpolation: null, script: null, 'plain-text': null,
};

type PrismToken = string | { type: string; content: PrismToken | PrismToken[] };

function toLines(tokens: readonly PrismToken[]): LineTokens[] {
  const lines: CodeToken[][] = [[]];
  const add = (text: string, className: string | null) => {
    text.split('\n').forEach((piece, index) => {
      if (index > 0) lines.push([]);
      if (piece === '') return;
      const line = lines[lines.length - 1];
      const previous = line.at(-1);
      // Neighbours of one colour become one element, and so does the space after them.
      if (previous !== undefined && (previous.className === className || piece.trim() === '')) previous.text += piece;
      else line.push({ text: piece, className });
    });
  };
  const walk = (token: PrismToken | readonly PrismToken[], className: string | null) => {
    if (typeof token === 'string') add(token, className);
    else if ('type' in token) {
      walk(token.content, Object.hasOwn(TOKEN_CLASSES, token.type) ? TOKEN_CLASSES[token.type] : className);
    } else token.forEach((inner) => walk(inner, className));
  };
  walk(tokens, null);
  return lines;
}

/** Larger texts, and texts with a minified line, stay plain: colouring them would freeze the page for no reader. */
const MAX_HIGHLIGHT_CHARS = 200_000;
const LONG_LINE = /[^\n]{5000}/;

function createHighlight(prism: typeof PrismInstance): Highlight {
  return (code, language) => {
    if (language === null || code.length > MAX_HIGHLIGHT_CHARS || LONG_LINE.test(code)) return null;
    const grammar = grammarOf(prism, language, code);
    return grammar === undefined ? null : toLines(prism.tokenize(code, grammar) as PrismToken[]);
  };
}

/* ---- Loading ------------------------------------------------------------------------------------------------------ */

let ready: Highlight | null = null;
let loading: Promise<Highlight> | null = null;
const listeners = new Set<() => void>();

/** Loads the grammars once. Rejects when the chunk could not be loaded; the next call tries again. */
export function loadHighlight(): Promise<Highlight> {
  loading ??= import('prism-react-renderer').then(
    ({ Prism }) => {
      ready = createHighlight(Prism);
      for (const notify of listeners) notify();
      return ready;
    },
    (error: unknown) => {
      loading = null;
      throw error;
    },
  );
  return loading;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Plain code is a complete fallback, so a chunk that does not load is not worth a message.
  loadHighlight().catch(() => {});
  return () => listeners.delete(listener);
}

/** The highlighter, loaded on first use; null until then and on the server. */
export function useHighlight(): Highlight | null {
  return useSyncExternalStore(
    subscribe,
    () => ready,
    () => null,
  );
}

/* ---- Lines to elements -------------------------------------------------------------------------------------------- */

/** One rendered line is cut here; the rest of a minified line helps nobody and stalls the layout. */
export const MAX_LINE_CHARS = 2_000;

/** A line as elements: coloured, or plain without `tokens`. `changed` words get `changedClassName` in one text colour. */
export function renderLine(
  text: string,
  tokens: LineTokens | null = null,
  changed: readonly TextRange[] | null = null,
  changedClassName = '',
): ReactNode {
  const shown = text.length > MAX_LINE_CHARS ? text.slice(0, MAX_LINE_CHARS) : text;
  if (tokens === null && changed === null) return shown;

  const nodes: ReactNode[] = [];
  let at = 0;
  const addUpTo = (end: number, className: string | null) => {
    if (end <= at) return;
    const piece = shown.slice(at, end);
    at = end;
    if (piece === '') return;
    nodes.push(className === null ? piece : <span key={nodes.length} className={className}>{piece}</span>);
  };

  const ranges = changed ?? [];
  const wordClassName = cn('rounded-sm text-code-foreground', changedClassName);
  let next = 0;
  let tokenEnd = 0;
  for (const token of tokens ?? [{ text, className: null }]) {
    tokenEnd += token.text.length;
    for (; next < ranges.length && ranges[next].start < tokenEnd; next += 1) {
      addUpTo(ranges[next].start, token.className);
      // The whole change, even over several tokens: those then add nothing until they are past it.
      addUpTo(ranges[next].end, wordClassName);
    }
    addUpTo(tokenEnd, token.className);
  }
  return nodes;
}
