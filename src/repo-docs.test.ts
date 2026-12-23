import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Docs guard (P6-T05; decisions P6-plan-05, P6-plan-08, P6-plan-10). Reads the front-page docs from disk, with no
 * network and no child process, and locks in:
 *   1. no unmeasured metric: no percentage and no currency amount in the docs;
 *   2. while the published eval index has no results, the README eval table, the write-up's Results section and the
 *      resume placeholders all say "pending";
 *   3. README shows the simulated demo GIF above its first section, and the GIF is a real GIF under the size budget;
 *   4. README has a Mermaid architecture diagram;
 *   5. every relative link, image and `#anchor` resolves (GitHub-style heading slugs);
 *   6. the GIF recorder (`npm run demo:gif`) is never wired into another script or a CI workflow.
 * Every check is a pure helper with its own negative tests below, so none of them can pass vacuously.
 */

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const GIF_PATH = 'docs/demo.gif';
/** Same constant as `GIF_BUDGET_BYTES` in scripts/record-demo-gif.mjs (decimal bytes, P6-plan-05). */
const GIF_BUDGET_BYTES = 8_000_000;
const PUBLISHED_INDEX_PATH = 'src/core/evals/published.generated.json';

interface ProseLine {
  /** 1-based line number in the file. */
  line: number;
  text: string;
}

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;

/** The lines of a Markdown file that are outside fenced code blocks (fence delimiters excluded). */
function proseLines(markdown: string): ProseLine[] {
  const out: ProseLine[] = [];
  let fence: string | null = null;
  markdown.split('\n').forEach((raw, index) => {
    const text = raw.replace(/\r$/, '');
    if (fence) {
      const close = new RegExp(`^ {0,3}${fence[0] === '`' ? '`' : '~'}{${fence.length},}\\s*$`);
      if (close.test(text)) fence = null;
      return;
    }
    const open = FENCE_OPEN.exec(text);
    if (open) {
      fence = open[1];
      return;
    }
    out.push({ line: index + 1, text });
  });
  return out;
}

/** Replaces inline code spans with a neutral placeholder, so code is never read as a link, heading text or prose. */
function stripInlineCode(text: string): string {
  return text.replace(/(`+)(?!`)(.*?[^`])\1(?!`)/g, 'code');
}

/** Removes link targets, bare URLs and `%XX` URL encodings (the deploy button URL holds `lawry98%2F`, P6-plan-10). */
function stripUrls(text: string): string {
  return text
    .replace(/\]\([^)]*\)/g, ']()')
    .replace(/<?https?:\/\/[^\s>]+>?/g, '')
    .replace(/%[0-9A-Fa-f]{2}/g, '');
}

interface Finding {
  line: number;
  match: string;
}

interface Measured {
  /** Values between 0 and 1 (rates such as `totals.precision`): may be quoted as percentages. */
  fractions: number[];
  /** Values whose key names USD (such as `totals.costPerReviewUsd`): may be quoted as amounts. */
  usd: number[];
}

/**
 * The numbers under `totals` of the published eval results (decision P6-T05-02). With `results: []` there are none, so
 * no metric may appear at all; once live results are published, a doc may quote a metric only if one of these values
 * rounds to it at the precision it is written with, so P6-F02 can fill the docs and a mistyped number still fails.
 */
function measuredMetrics(results: readonly unknown[]): Measured {
  const measured: Measured = { fractions: [], usd: [] };
  const walk = (value: unknown, key: string): void => {
    if (typeof value === 'number' && Number.isFinite(value)) {
      if (value >= 0 && value <= 1) measured.fractions.push(value);
      if (/usd/i.test(key)) measured.usd.push(value);
    } else if (Array.isArray(value)) {
      value.forEach((item) => walk(item, key));
    } else if (value !== null && typeof value === 'object') {
      for (const [childKey, child] of Object.entries(value)) walk(child, childKey);
    }
  };
  for (const result of results) {
    if (result !== null && typeof result === 'object') walk((result as { totals?: unknown }).totals, 'totals');
  }
  return measured;
}

/** True when `quoted` (as written, e.g. "82.4") is some measured value times `scale`, rounded to its decimals. */
function isMeasured(quoted: string, measured: readonly number[], scale: number): boolean {
  const dot = quoted.indexOf('.');
  const tolerance = 0.5 * 10 ** -(dot === -1 ? 0 : quoted.length - dot - 1) + 1e-9;
  return measured.some((value) => Math.abs(value * scale - Number(quoted)) <= tolerance);
}

const PERCENTAGE = /(\d+(?:\.\d+)?)\s?%/g;

/**
 * Check 1a: percentages anywhere in the file (code included), after stripping link targets, URLs and encodings;
 * a percentage of a measured fraction (`totals.precision` 0.8235 quoted as 82%) is allowed.
 */
function findPercentages(markdown: string, fractions: readonly number[] = []): Finding[] {
  const found: Finding[] = [];
  markdown.split('\n').forEach((text, index) => {
    for (const match of stripUrls(text).matchAll(PERCENTAGE)) {
      if (!isMeasured(match[1], fractions, 100)) found.push({ line: index + 1, match: match[0] });
    }
  });
  return found;
}

const AMOUNT = '(\\d+(?:\\.\\d+)?)';
const CURRENCY = new RegExp(
  `[$€£]\\s?${AMOUNT}|\\b${AMOUNT}\\s?(?:USD|EUR|GBP)\\b|\\b(?:USD|EUR|GBP)\\s?${AMOUNT}`,
  'g',
);

/**
 * Check 1b: currency amounts in prose; a measured amount (`totals.costPerReviewUsd`) is allowed. Fenced and inline
 * code are skipped, because shell and awk use `$0`, `$1` (decision P6-T05-01); bracketed placeholders such as
 * `[cost per review: pending live eval]` hold no digits.
 */
function findCurrency(markdown: string, usd: readonly number[] = []): Finding[] {
  const found: Finding[] = [];
  for (const { line, text } of proseLines(markdown)) {
    for (const match of stripUrls(stripInlineCode(text)).matchAll(CURRENCY)) {
      const amount = match[1] ?? match[2] ?? match[3];
      if (!isMeasured(amount, usd, 1)) found.push({ line, match: match[0] });
    }
  }
  return found;
}

const ATX_HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;

interface Heading {
  line: number;
  level: number;
  text: string;
}

function headings(markdown: string): Heading[] {
  const out: Heading[] = [];
  for (const { line, text } of proseLines(markdown)) {
    const match = ATX_HEADING.exec(text);
    if (match) out.push({ line, level: match[1].length, text: (match[2] ?? '').trim() });
  }
  return out;
}

const NOT_SLUG_CHARACTER = new RegExp('[^\\p{L}\\p{N} _-]', 'gu');

/**
 * GitHub-style slug of one heading: the rendered text (link and image syntax reduced to the link text), lowercased,
 * every character other than letters, digits, spaces, `-` and `_` dropped, then each space turned into `-`.
 */
function githubSlug(headingText: string): string {
  return headingText
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .trim()
    .toLowerCase()
    .replace(NOT_SLUG_CHARACTER, '')
    .replace(/ /g, '-');
}

/** Every heading anchor of a file; a repeated slug gets `-1`, `-2`, ... like GitHub. */
function headingSlugs(markdown: string): Set<string> {
  const seen = new Map<string, number>();
  const slugs = new Set<string>();
  for (const heading of headings(markdown)) {
    const base = githubSlug(heading.text);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    slugs.add(count === 0 ? base : `${base}-${count}`);
  }
  return slugs;
}

interface Link {
  line: number;
  target: string;
}

/**
 * Link and image targets outside code: inline `[text](target)` / `![alt](target)` (also nested, as in badge links),
 * reference definitions `[id]: target`, and HTML `src` / `href` attributes.
 */
function extractLinks(markdown: string): Link[] {
  const links: Link[] = [];
  for (const { line, text } of proseLines(markdown)) {
    const prose = stripInlineCode(text);
    const patterns = [
      /\]\(\s*<?([^)\s>]*)>?(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g,
      /^ {0,3}\[[^\]]+\]:\s*<?([^\s>]+)>?/g,
      /\b(?:src|href)\s*=\s*["']([^"']*)["']/g,
    ];
    for (const pattern of patterns) {
      for (const match of prose.matchAll(pattern)) links.push({ line, target: match[1] });
    }
  }
  return links;
}

/** http(s), mailto and any other URL scheme are external and not checked (no network). */
function isExternal(target: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(target);
}

interface DocsFs {
  exists(absolutePath: string): boolean;
  read(absolutePath: string): string;
}

/** Check 5: every relative link and image resolves inside the repo, and every anchor matches a heading slug. */
function linkProblems(root: string, docPath: string, markdown: string, fs: DocsFs): string[] {
  const problems: string[] = [];
  const docAbsolute = resolve(root, docPath);
  for (const { line, target } of extractLinks(markdown)) {
    const where = `${docPath}:${line} (${target})`;
    if (target === '') {
      problems.push(`${where}: empty link target`);
      continue;
    }
    if (isExternal(target)) continue;
    const hash = target.indexOf('#');
    const pathPart = (hash === -1 ? target : target.slice(0, hash)).replace(/\?.*$/, '');
    const fragment = hash === -1 ? '' : target.slice(hash + 1);
    let decodedPath: string;
    let decodedFragment: string;
    try {
      decodedPath = decodeURIComponent(pathPart);
      decodedFragment = decodeURIComponent(fragment);
    } catch {
      problems.push(`${where}: malformed URL encoding`);
      continue;
    }
    let resolved = docAbsolute;
    if (decodedPath !== '') {
      resolved = decodedPath.startsWith('/') ? join(root, decodedPath) : resolve(dirname(docAbsolute), decodedPath);
      const inside = relative(root, resolved);
      if (inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
        problems.push(`${where}: points outside the repository`);
        continue;
      }
      if (!fs.exists(resolved)) {
        problems.push(`${where}: ${relative(root, resolved).split(sep).join('/')} does not exist`);
        continue;
      }
    }
    if (hash === -1) continue;
    if (decodedFragment === '') {
      problems.push(`${where}: empty anchor`);
    } else if (/\.md$/i.test(resolved)) {
      if (!headingSlugs(decodedPath === '' ? markdown : fs.read(resolved)).has(decodedFragment)) {
        problems.push(`${where}: no heading with anchor #${decodedFragment}`);
      }
    } else if (!/^L\d+(-L\d+)?$/.test(decodedFragment)) {
      problems.push(`${where}: anchor on a non-Markdown file is not a line anchor`);
    }
  }
  return problems;
}

/** The lines under the first heading matching `pattern`, up to the next heading of the same or higher level. */
function sectionLines(markdown: string, pattern: RegExp): ProseLine[] | null {
  const lines = proseLines(markdown);
  const start = lines.findIndex(({ text }) => {
    const match = ATX_HEADING.exec(text);
    return match !== null && pattern.test((match[2] ?? '').trim());
  });
  if (start === -1) return null;
  const level = ATX_HEADING.exec(lines[start].text)?.[1].length ?? 1;
  const body: ProseLine[] = [];
  for (const entry of lines.slice(start + 1)) {
    const match = ATX_HEADING.exec(entry.text);
    if (match && match[1].length <= level) break;
    body.push(entry);
  }
  return body;
}

/** Check 2: while no eval result is published, the README table, the write-up Results and the resume say pending. */
function pendingProblems(readme: string, writeup: string, resume: string): string[] {
  const problems: string[] = [];
  const evals = sectionLines(readme, /^Evals?\b/i);
  if (!evals) {
    problems.push('README.md: no "Evals" section');
  } else {
    const firstRow = evals.findIndex(({ text }) => text.trimStart().startsWith('|'));
    const table: ProseLine[] = [];
    for (const entry of firstRow === -1 ? [] : evals.slice(firstRow)) {
      if (!entry.text.trimStart().startsWith('|')) break;
      table.push(entry);
    }
    if (table.length < 2 || !/^\s*\|?\s*:?-{3,}/.test(table[1].text)) {
      problems.push('README.md: no eval table (header and separator row) in the Evals section');
    } else {
      const rows = table.slice(2);
      if (rows.length === 0) problems.push('README.md: the eval table has no data rows');
      for (const row of rows) {
        if (!/pending/i.test(row.text)) problems.push(`README.md:${row.line}: eval table row does not say pending`);
      }
    }
  }
  const results = sectionLines(writeup, /^Results\b/i);
  if (!results) {
    problems.push('docs/WRITEUP.md: no "Results" heading');
  } else if (!results.some(({ text }) => /pending/i.test(text))) {
    problems.push('docs/WRITEUP.md: the Results section does not say pending');
  }
  if (!resume.includes('pending live eval')) {
    problems.push('docs/RESUME_BULLETS.md: no "pending live eval" placeholder');
  }
  return problems;
}

const GIF_EMBED = new RegExp(`!\\[[^\\]]*\\]\\(\\s*<?(?:\\./)?${GIF_PATH.replace(/\./g, '\\.')}[\\s>)]`);

/** Check 3a: README embeds the GIF before its first `## ` heading, with "simulated" within the next 3 lines. */
function gifEmbedProblem(readme: string): string | null {
  const lines = proseLines(readme);
  const firstSection = lines.findIndex(({ text }) => text.startsWith('## '));
  const embed = lines.findIndex(({ text }) => GIF_EMBED.test(stripInlineCode(text)));
  if (embed === -1) return `README.md: no image embedding ${GIF_PATH}`;
  if (firstSection !== -1 && embed > firstSection) return `README.md: ${GIF_PATH} is embedded after the first section`;
  const following = lines.filter(({ line }) => line > lines[embed].line && line <= lines[embed].line + 3);
  if (!following.some(({ text }) => /simulated/i.test(text))) {
    return `README.md:${lines[embed].line}: no "simulated" caption within 3 lines after the GIF`;
  }
  return null;
}

/** Check 3b: the GIF exists, starts with a GIF signature and is under the byte budget. */
function gifFileProblem(bytes: Buffer | null): string | null {
  if (bytes === null) return `${GIF_PATH} is missing`;
  const signature = bytes.subarray(0, 6).toString('latin1');
  if (signature !== 'GIF89a' && signature !== 'GIF87a') {
    return `${GIF_PATH} is not a GIF (starts with ${JSON.stringify(signature)})`;
  }
  if (bytes.length >= GIF_BUDGET_BYTES) return `${GIF_PATH} is ${bytes.length} bytes, budget < ${GIF_BUDGET_BYTES}`;
  return null;
}

/** Check 4: a closed ```mermaid fenced block with content. */
function hasMermaidBlock(markdown: string): boolean {
  const lines = markdown.split('\n').map((text) => text.replace(/\r$/, ''));
  for (let index = 0; index < lines.length; index += 1) {
    const open = /^ {0,3}(`{3,}|~{3,})\s*mermaid\s*$/.exec(lines[index]);
    if (!open) continue;
    const close = new RegExp(`^ {0,3}${open[1][0] === '`' ? '`' : '~'}{${open[1].length},}\\s*$`);
    const end = lines.findIndex((text, at) => at > index && close.test(text));
    if (end !== -1 && lines.slice(index + 1, end).some((text) => text.trim() !== '')) return true;
  }
  return false;
}

const RECORDER = /demo:gif|record-demo-gif/;

/** Check 6: `demo:gif` runs the recorder, and nothing else (scripts, workflows) mentions it. */
function recorderProblems(scripts: Record<string, string>, workflows: { name: string; text: string }[]): string[] {
  const problems: string[] = [];
  if (!scripts['demo:gif']?.includes('record-demo-gif')) {
    problems.push('package.json: the demo:gif script does not run record-demo-gif');
  }
  for (const [name, command] of Object.entries(scripts)) {
    if (name !== 'demo:gif' && RECORDER.test(command)) {
      problems.push(`package.json: script "${name}" runs the recorder`);
    }
  }
  for (const workflow of workflows) {
    if (RECORDER.test(workflow.text)) problems.push(`${workflow.name}: mentions the recorder`);
  }
  return problems;
}

// ---------------------------------------------------------------------------------------------------------------
// Repository files

function readRepo(path: string): string {
  return readFileSync(join(ROOT, path), 'utf8');
}

function markdownUnder(directory: string): string[] {
  return readdirSync(join(ROOT, directory), { withFileTypes: true })
    .flatMap((entry) => {
      const path = `${directory}/${entry.name}`;
      if (entry.isDirectory()) return markdownUnder(path);
      return entry.isFile() && entry.name.endsWith('.md') ? [path] : [];
    })
    .sort();
}

/** README.md, docs/**\/*.md, evals/README.md and demo/README.md. */
function guardedDocs(): string[] {
  return ['README.md', ...markdownUnder('docs'), 'evals/README.md', 'demo/README.md'];
}

const repoFs: DocsFs = {
  exists: (path) => existsSync(path),
  read: (path) => (statSync(path).isFile() ? readFileSync(path, 'utf8') : ''),
};

function publishedResults(): unknown[] {
  const index: unknown = JSON.parse(readRepo(PUBLISHED_INDEX_PATH));
  const results = (index as { results?: unknown }).results;
  if (!Array.isArray(results)) throw new Error(`${PUBLISHED_INDEX_PATH}: "results" is not an array`);
  return results;
}

const published = publishedResults();
const resultsPublished = published.length > 0;
const measured = measuredMetrics(published);

describe('repository docs', () => {
  const docs = guardedDocs();

  it('guards the front-page docs', () => {
    expect(docs).toEqual(
      expect.arrayContaining([
        'README.md',
        'docs/WRITEUP.md',
        'docs/RESUME_BULLETS.md',
        'docs/VIDEO_SCRIPT.md',
        'docs/WEB_APP.md',
        'evals/README.md',
        'demo/README.md',
      ]),
    );
    for (const doc of docs) expect(existsSync(join(ROOT, doc)), doc).toBe(true);
  });

  it('state no unmeasured percentage', () => {
    const found = docs.flatMap((doc) =>
      findPercentages(readRepo(doc), measured.fractions).map((f) => `${doc}:${f.line} ${f.match}`),
    );
    expect(found).toEqual([]);
  });

  it('state no currency amount', () => {
    const found = docs.flatMap((doc) =>
      findCurrency(readRepo(doc), measured.usd).map((f) => `${doc}:${f.line} ${f.match}`),
    );
    expect(found).toEqual([]);
  });

  it('read the published eval index', () => {
    expect(Array.isArray(publishedResults())).toBe(true);
  });

  // When live results are committed to the index, P6-F02 fills these docs from it and this branch stops applying.
  it.skipIf(resultsPublished)('say results are pending while the published index has no results', () => {
    const readme = readRepo('README.md');
    expect(pendingProblems(readme, readRepo('docs/WRITEUP.md'), readRepo('docs/RESUME_BULLETS.md'))).toEqual([]);
  });

  it('show the simulated demo GIF at the top of README', () => {
    expect(gifEmbedProblem(readRepo('README.md'))).toBeNull();
  });

  it(`keep ${GIF_PATH} a GIF under ${GIF_BUDGET_BYTES} bytes`, () => {
    const path = join(ROOT, GIF_PATH);
    expect(gifFileProblem(existsSync(path) ? readFileSync(path) : null)).toBeNull();
  });

  it('include a Mermaid diagram in README', () => {
    expect(hasMermaidBlock(readRepo('README.md'))).toBe(true);
  });

  it('have no broken relative link, image or anchor', () => {
    const problems = docs.flatMap((doc) => linkProblems(ROOT, doc, readRepo(doc), repoFs));
    expect(problems).toEqual([]);
  });

  it('never wire the GIF recorder into another script or CI', () => {
    const { scripts } = JSON.parse(readRepo('package.json')) as { scripts: Record<string, string> };
    const workflowDir = '.github/workflows';
    const workflows = readdirSync(join(ROOT, workflowDir))
      .filter((name) => /\.ya?ml$/.test(name))
      .map((name) => ({ name: `${workflowDir}/${name}`, text: readRepo(`${workflowDir}/${name}`) }));
    expect(workflows.length).toBeGreaterThan(0);
    expect(recorderProblems(scripts, workflows)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Helper tests: each check must catch a violation.

describe('docs guard helpers', () => {
  it('findPercentages catches percentages but not URL encodings or link targets', () => {
    expect(findPercentages('Precision is 42%.\nRecall 3.5 % here.').map((f) => [f.line, f.match])).toEqual([
      [1, '42%'],
      [2, '3.5 %'],
    ]);
    const deployButton = '[Deploy](https://vercel.com/new?repository-url=https%3A%2F%2Fgithub.com%2Flawry98%2Fx)';
    expect(findPercentages(deployButton)).toEqual([]);
    expect(findPercentages('bare https://example.com/a%2Fb98%2F and lawry98%2F')).toEqual([]);
    expect(findPercentages('[precision: pending live eval], [recall: pending live eval]')).toEqual([]);
    expect(findPercentages('```\nloss went down 12%\n```')).toHaveLength(1);
  });

  it('findPercentages allows only percentages of measured fractions', () => {
    const { fractions } = measuredMetrics([
      { totals: { precision: 0.8235, recall: 0.5, clean: { cases: 12 } }, cases: [0.42] },
    ]);
    expect(fractions).toEqual([0.8235, 0.5]);
    expect(findPercentages('Precision 82%, 82.4%, 82.35 %; recall 50%.', fractions)).toEqual([]);
    expect(findPercentages('Precision 83%, 82.2%; per case 42%.', fractions).map((f) => f.match)).toEqual([
      '83%',
      '82.2%',
      '42%',
    ]);
    expect(measuredMetrics([])).toEqual({ fractions: [], usd: [] });
  });

  it('findCurrency catches amounts in prose but not shell variables in code', () => {
    expect(findCurrency('About $0.02 per review, or 3 USD, or €5, or USD 4.').map((f) => f.match)).toEqual([
      '$0.02',
      '3 USD',
      '€5',
      'USD 4',
    ]);
    expect(findCurrency("Use `awk '{print $0}'` here.\n```bash\necho $1\n```")).toEqual([]);
    expect(findCurrency('`EVAL_BUDGET_USD` (a setting that defaults to 10); EVAL_BUDGET_USD=10')).toEqual([]);
    expect(findCurrency('[cost per review: pending live eval]')).toEqual([]);
    const { usd } = measuredMetrics([{ totals: { costPerReviewUsd: 0.0123, casesRun: 40 } }]);
    expect(usd).toEqual([0.0123]);
    expect(findCurrency('| $0.0123 | about $0.01 per review |', usd)).toEqual([]);
    expect(findCurrency('about $0.02 per review, $40 in total', usd).map((f) => f.match)).toEqual(['$0.02', '$40']);
  });

  it('githubSlug follows GitHub heading anchors', () => {
    expect(githubSlug('GitHub PR reviews (`/api/review`)')).toBe('github-pr-reviews-apireview');
    expect(githubSlug('Remote: `https://<deployment>/api/mcp`')).toBe('remote-httpsdeploymentapimcp');
    expect(githubSlug('Share links: `PUBLIC_BASE_URL`')).toBe('share-links-public_base_url');
    expect(githubSlug('5c. GitHub App review')).toBe('5c-github-app-review');
    expect(githubSlug('See [the docs](docs/CLI.md) now')).toBe('see-the-docs-now');
    expect(githubSlug('Demo credits, BYOK  and share links')).toBe('demo-credits-byok--and-share-links');
  });

  it('headingSlugs numbers repeats and ignores fenced code', () => {
    const slugs = headingSlugs('# Logs\n## Logs\n### Logs ###\n```\n# Not a heading\n```\n#hashtag');
    expect([...slugs]).toEqual(['logs', 'logs-1', 'logs-2']);
  });

  it('extractLinks finds nested, reference and HTML links outside code only', () => {
    const markdown = [
      '[![CI](https://ci/badge.svg)](https://ci/run) and [a](docs/A.md#x "title")',
      '`[not](a-link.md)` and ![img](./pic.png)',
      '```',
      '[inside](fence.md)',
      '```',
      '[ref]: ../other.md',
      '<img src="docs/demo.gif" alt="x">',
    ].join('\n');
    expect(extractLinks(markdown)).toEqual([
      { line: 1, target: 'https://ci/badge.svg' },
      { line: 1, target: 'https://ci/run' },
      { line: 1, target: 'docs/A.md#x' },
      { line: 2, target: './pic.png' },
      { line: 6, target: '../other.md' },
      { line: 7, target: 'docs/demo.gif' },
    ]);
  });

  it('linkProblems reports missing files, broken anchors and escapes from the repo', () => {
    const root = resolve('/repo');
    const files = new Map<string, string>([
      [resolve(root, 'README.md'), '# Title\n## Status\n'],
      [resolve(root, 'docs/A.md'), '# A\n## Sandbox proofs\n## Logs\n## Logs\n'],
      [resolve(root, 'docs/pic.png'), ''],
    ]);
    const fs: DocsFs = { exists: (path) => files.has(path), read: (path) => files.get(path) ?? '' };
    const ok = [
      '[a](#sandbox-proofs) [b](../README.md#status) [c](pic.png) [d](#logs-1) [e](/README.md)',
      '[f](https://example.com/x#y) [g](mailto:a@b.c) [h](A.md) [i](pic.png#L3)',
    ].join('\n');
    expect(linkProblems(root, 'docs/A.md', `# A\n## Sandbox proofs\n## Logs\n## Logs\n${ok}`, fs)).toEqual([]);
    const bad = [
      '[a](#broken-anchor)',
      '[b](missing.md)',
      '[c](../README.md#nope)',
      '[d](../../outside.md)',
      '[e](pic.png#section)',
      '[f]()',
      '[g](#logs-2)',
    ].join('\n');
    expect(linkProblems(root, 'docs/A.md', `# A\n## Sandbox proofs\n## Logs\n## Logs\n${bad}`, fs)).toEqual([
      'docs/A.md:5 (#broken-anchor): no heading with anchor #broken-anchor',
      'docs/A.md:6 (missing.md): docs/missing.md does not exist',
      'docs/A.md:7 (../README.md#nope): no heading with anchor #nope',
      'docs/A.md:8 (../../outside.md): points outside the repository',
      'docs/A.md:9 (pic.png#section): anchor on a non-Markdown file is not a line anchor',
      'docs/A.md:10 (): empty link target',
      'docs/A.md:11 (#logs-2): no heading with anchor #logs-2',
    ]);
  });

  it('pendingProblems requires pending in every eval row, the write-up Results and the resume', () => {
    const readme = [
      '# X',
      '## Evals',
      '| Config | Precision |',
      '| --- | --- |',
      '| pending (single-agent) | pending |',
      '| pending (multi-agent) | pending |',
      '## Next',
    ].join('\n');
    const writeup = '# W\n## Results\n\nPending. Nothing measured.\n## Lessons\n';
    const resume = '- Cut review time [precision: pending live eval].';
    expect(pendingProblems(readme, writeup, resume)).toEqual([]);
    expect(
      pendingProblems(
        readme.replace('| pending (multi-agent) | pending |', '| multi-agent | 0.91 |'),
        writeup.replace('Pending. Nothing measured.', 'We measured it.'),
        '- Precision of 0.9.',
      ),
    ).toEqual([
      'README.md:6: eval table row does not say pending',
      'docs/WRITEUP.md: the Results section does not say pending',
      'docs/RESUME_BULLETS.md: no "pending live eval" placeholder',
    ]);
    expect(pendingProblems('# X\n## Evals\nNo table.\n', '# W\n## Lessons\npending\n', resume)).toEqual([
      'README.md: no eval table (header and separator row) in the Evals section',
      'docs/WRITEUP.md: no "Results" heading',
    ]);
    expect(pendingProblems('# X\n## Evals\n| a |\n| --- |\n', writeup, resume)).toEqual([
      'README.md: the eval table has no data rows',
    ]);
    expect(pendingProblems('# X\n', writeup, resume)).toEqual(['README.md: no "Evals" section']);
  });

  it('gifEmbedProblem wants the GIF above the first section with a simulated caption', () => {
    const good = '# T\n\n![Replay](docs/demo.gif)\n\n*Simulated replay.*\n## Status\n';
    expect(gifEmbedProblem(good)).toBeNull();
    const late = '# T\n## Status\n![Replay](docs/demo.gif)\n*Simulated*\n';
    expect(gifEmbedProblem(late)).toMatch(/after the first section/);
    expect(gifEmbedProblem('# T\n![Simulated](docs/demo.gif)\n\n\n\n*Simulated*\n')).toMatch(/no "simulated" caption/);
    expect(gifEmbedProblem('# T\nSee `![x](docs/demo.gif)`.\n## S\n')).toMatch(/no image embedding/);
    expect(gifEmbedProblem('# T\n![x](docs/demo.gif.bak)\nSimulated\n')).toMatch(/no image embedding/);
  });

  it('gifFileProblem checks presence, signature and budget', () => {
    const gif = (size: number, signature = 'GIF89a') => {
      const bytes = Buffer.alloc(size);
      bytes.write(signature, 0, 'latin1');
      return bytes;
    };
    expect(gifFileProblem(gif(1024))).toBeNull();
    expect(gifFileProblem(gif(1024, 'GIF87a'))).toBeNull();
    expect(gifFileProblem(gif(GIF_BUDGET_BYTES - 1))).toBeNull();
    expect(gifFileProblem(gif(GIF_BUDGET_BYTES))).toMatch(/budget/);
    expect(gifFileProblem(gif(1024, '\x89PNG\r\n'))).toMatch(/not a GIF/);
    expect(gifFileProblem(null)).toMatch(/missing/);
  });

  it('hasMermaidBlock wants a closed, non-empty mermaid fence', () => {
    expect(hasMermaidBlock('# A\n```mermaid\nflowchart LR\n  a --> b\n```\n')).toBe(true);
    expect(hasMermaidBlock('```js\nflowchart LR\n```\n')).toBe(false);
    expect(hasMermaidBlock('```mermaid\nflowchart LR\n')).toBe(false);
    expect(hasMermaidBlock('```mermaid\n\n```\n')).toBe(false);
    expect(hasMermaidBlock('Use a `mermaid` block.')).toBe(false);
  });

  it('recorderProblems flags any script or workflow that runs the recorder', () => {
    const scripts = { build: 'next build', 'demo:gif': 'node scripts/record-demo-gif.mjs' };
    const ci = { name: 'ci.yml', text: 'run: npm test' };
    expect(recorderProblems(scripts, [ci])).toEqual([]);
    expect(
      recorderProblems(
        { ...scripts, test: 'vitest run && npm run demo:gif', build: 'node scripts/record-demo-gif.mjs' },
        [{ name: 'deploy.yml', text: 'run: npm run demo:gif' }],
      ),
    ).toEqual([
      'package.json: script "build" runs the recorder',
      'package.json: script "test" runs the recorder',
      'deploy.yml: mentions the recorder',
    ]);
    expect(recorderProblems({ build: 'next build' }, [ci])).toEqual([
      'package.json: the demo:gif script does not run record-demo-gif',
    ]);
  });
});
