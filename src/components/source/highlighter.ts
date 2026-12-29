/**
 * The highlighter itself: the grammars and what their tokens look like. It is a chunk of its own that `useHighlight` loads
 * after the text, so nothing else may import a value from here.
 */
import { Prism } from 'prism-react-renderer';

import type { CodeLanguage, CodeToken, Highlight, LineTokens } from '@/components/source/highlight';

/** Grammars that are missing here. Java, C# and PHP share the C-like one with their own keywords; Ruby stays plain. */
const KEYWORDS = {
  java: 'abstract|assert|boolean|break|byte|case|catch|char|class|const|continue|default|do|double|else|enum|extends|final|finally|float|for|if|implements|import|instanceof|int|interface|long|native|new|null|package|permits|private|protected|public|record|return|sealed|short|static|strictfp|super|switch|synchronized|this|throw|throws|transient|try|var|void|volatile|while|yield',
  csharp: 'abstract|as|async|await|base|bool|break|byte|case|catch|char|checked|class|const|continue|decimal|default|delegate|do|double|else|enum|event|explicit|extern|finally|fixed|float|for|foreach|get|if|implicit|in|int|interface|internal|is|lock|long|namespace|new|null|object|operator|out|override|params|private|protected|public|readonly|record|ref|required|return|sbyte|sealed|set|short|sizeof|stackalloc|static|string|struct|switch|this|throw|try|typeof|uint|ulong|unchecked|unsafe|ushort|using|var|virtual|void|volatile|when|where|while|yield',
  php: 'abstract|and|array|as|break|callable|case|catch|class|clone|const|continue|declare|default|do|echo|else|elseif|empty|enum|extends|final|finally|fn|for|foreach|function|global|if|implements|include|include_once|instanceof|insteadof|interface|isset|list|match|namespace|new|null|or|print|private|protected|public|readonly|require|require_once|return|static|switch|throw|trait|try|unset|use|var|while|xor|yield',
} as const;

function grammarOf(language: CodeLanguage, code: string) {
  switch (language) {
    case 'java':
    case 'csharp':
    case 'php': {
      const id = `${language}-like`;
      Prism.languages[id] ??= Prism.languages.extend('clike', {
        keyword: new RegExp(`\\b(?:${KEYWORDS[language]})\\b`),
        ...(language === 'php' ? { comment: /\/\*[\s\S]*?(?:\*\/|$)|(?:\/\/|#(?!\[)).*/ } : { annotation: /@\w+/ }),
      });
      return Prism.languages[id];
    }
    // The JSX grammars read some comparisons and type arguments as tags, so they are only used where there are tags.
    case 'javascript':
    case 'typescript': {
      const hasTags = /<\/[A-Za-z>]|\/>/.test(code);
      return Prism.languages[hasTags ? (language === 'javascript' ? 'jsx' : 'tsx') : language];
    }
    default:
      return Prism.languages[language];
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
  comment: COMMENT, 'doc-comment': COMMENT, prolog: COMMENT, doctype: COMMENT, cdata: COMMENT,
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

export const highlight: Highlight = (code, language) => {
  if (language === null || code.length > MAX_HIGHLIGHT_CHARS || LONG_LINE.test(code)) return null;
  const grammar = grammarOf(language, code);
  return grammar === undefined ? null : toLines(Prism.tokenize(code, grammar) as PrismToken[]);
};
