'use client';

import { useSyncExternalStore, type ReactNode } from 'react';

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

/* ---- Loading ------------------------------------------------------------------------------------------------------ */

let ready: Highlight | null = null;
let loading: Promise<Highlight> | null = null;
const listeners = new Set<() => void>();

/** Loads the grammars once. Rejects when the chunk could not be loaded; the next call tries again. */
export function loadHighlight(): Promise<Highlight> {
  loading ??= import('@/components/source/highlighter').then(
    ({ highlight }) => {
      ready = highlight;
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

/** What changed words are: inserted or deleted, for everybody who does not see their background. */
export interface ChangedWords {
  tag: 'ins' | 'del';
  className: string;
}

/** A line as elements: coloured, or plain without `tokens`. The `changed` parts are one element each, in one text colour. */
export function renderLine(
  text: string,
  tokens: LineTokens | null = null,
  changed: readonly TextRange[] | null = null,
  { tag: Changed, className: changedClassName }: ChangedWords = { tag: 'ins', className: '' },
): ReactNode {
  const shown = text.length > MAX_LINE_CHARS ? text.slice(0, MAX_LINE_CHARS) : text;
  if (tokens === null && changed === null) return shown;

  const nodes: ReactNode[] = [];
  let at = 0;
  const addUpTo = (end: number, className: string | null, Tag: 'span' | ChangedWords['tag'] = 'span') => {
    if (end <= at) return;
    const piece = shown.slice(at, end);
    at = end;
    if (piece === '') return;
    nodes.push(className === null ? piece : <Tag key={nodes.length} className={className}>{piece}</Tag>);
  };

  const ranges = changed ?? [];
  // Forced colours take the background away, so there the words are underlined.
  const wordClassName = cn('rounded-sm text-code-foreground no-underline forced-colors:underline', changedClassName);
  let next = 0;
  let tokenEnd = 0;
  for (const token of tokens ?? [{ text, className: null }]) {
    tokenEnd += token.text.length;
    for (; next < ranges.length && ranges[next].start < tokenEnd; next += 1) {
      addUpTo(ranges[next].start, token.className);
      // The whole change, even over several tokens: those then add nothing until they are past it.
      addUpTo(ranges[next].end, wordClassName, Changed);
    }
    addUpTo(tokenEnd, token.className);
  }
  return nodes;
}
