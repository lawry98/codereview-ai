/**
 * Helpers for tests lie next to what they test, and only a comment says what they are. This follows every import from the
 * pages, the routes and the bins, and fails when one of them would bring a helper along into what is shipped.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = resolve(import.meta.dirname, '..');
/** What Next.js starts from. */
const APP_ENTRY = /^app\/(?:.*\/)?(?:page|layout|template|route|loading|not-found|error|global-error|default|icon|apple-icon|opengraph-image|twitter-image|manifest|robots|sitemap)\.tsx?$/;
/** The bins (`tsup.config.ts`), and what Next.js looks for beside `app`. */
const OTHER_ENTRIES = ['cli/index.ts', 'mcp/bin.ts', 'proxy.ts', 'middleware.ts', 'instrumentation.ts', 'instrumentation-client.ts'];

/** Imports that are left once the types are gone, also those that load something later. */
const STATIC = /^\s*(?:import|export)\s+(?!type\b)(?:([^;'"]*?)\bfrom\s+)?['"]([^'"]+)['"]/gm;
const DYNAMIC = /\bimport\(\s*(?:\/\*.*?\*\/\s*)?['"]([^'"]+)['"]\s*\)/g;
const ONLY_TYPES = /^\{(?:\s*type\s+[^,}]+,?)+\s*\}\s*$/;

const TEST_TOOL = /^(?:vitest|jsdom|playwright(?:-core)?|@playwright\/|@testing-library\/)/;
const HELPER = /(?:^|\/)(?:test|__fixtures__|e2e)\/|\.test\.tsx?$|(?:^|\/)(?:testing|test-[\w-]+|fake-[\w-]+|(?:[\w-]+-)?fixtures?)\.tsx?$/;

function importsOf(text: string): string[] {
  const kept = [...text.matchAll(STATIC)].filter(([, names = '']) => !ONLY_TYPES.test(names)).map(([, , name]) => name);
  return [...kept, ...[...text.matchAll(DYNAMIC)].map(([, name]) => name)];
}

function fileOf(name: string, from: string): string | null {
  if (!name.startsWith('@/') && !name.startsWith('.')) return null;
  const base = name.startsWith('@/') ? join(SRC, name.slice(2)) : resolve(dirname(from), name);
  return [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find((path) => /\.\w+$/.test(path) && existsSync(path)) ?? null;
}

/** Every module that `entries` need, with the way to it. Names from the root of `src`. */
function modulesFrom(entries: readonly string[]): { ways: Map<string, string[]>; packages: Map<string, string[]> } {
  const ways = new Map<string, string[]>();
  const packages = new Map<string, string[]>();
  const visit = (file: string, before: string[]) => {
    const name = relative(SRC, file).replaceAll('\\', '/');
    if (ways.has(name)) return;
    const way = [...before, name];
    ways.set(name, way);
    if (!/\.tsx?$/.test(name)) return;
    for (const imported of importsOf(readFileSync(file, 'utf8'))) {
      const next = fileOf(imported, file);
      if (next !== null) visit(next, way);
      else if (!packages.has(imported)) packages.set(imported, [...way, imported]);
    }
  };
  for (const entry of entries) visit(join(SRC, entry), []);
  return { ways, packages };
}

const allFiles = readdirSync(SRC, { recursive: true }).map((name) => String(name).replaceAll('\\', '/'));
const ENTRIES = [...allFiles.filter((name) => APP_ENTRY.test(name)), ...OTHER_ENTRIES.filter((name) => allFiles.includes(name))];

describe('what is shipped', () => {
  const { ways, packages } = modulesFrom(ENTRIES);

  it('is found from the pages, the routes and the bins', () => {
    expect(ENTRIES).toEqual(expect.arrayContaining(['app/page.tsx', 'app/api/review/route.ts', 'cli/index.ts', 'mcp/bin.ts']));
    // One that is only loaded later, one behind the public API of core.
    expect([...ways.keys()]).toEqual(
      expect.arrayContaining(['components/account/review/AccountReview.tsx', 'core/store/upstash.ts', 'cli/main.ts', 'mcp/stdio.ts']),
    );
  });

  it('has no helper of a test in it', () => {
    expect([...ways].filter(([name]) => HELPER.test(name)).map(([, way]) => way)).toEqual([]);
    expect([...packages].filter(([name]) => TEST_TOOL.test(name)).map(([, way]) => way)).toEqual([]);
  });

  it('has nothing from outside of src but the package file', () => {
    expect([...ways.keys()].filter((name) => name.startsWith('..') && name !== '../package.json')).toEqual([]);
  });
});

describe('the look at the imports', () => {
  it.each([
    'src/test/account-fixtures.ts',
    'src/app/api/account/testing.ts',
    'src/core/account/test-stores.ts',
    'src/core/store/fake-upstash.ts',
    'src/core/github/__fixtures__/user-api.ts',
    'src/components/account/review/own-review-fixture.tsx',
  ])('knows %s as a helper', (file) => {
    expect(existsSync(resolve(SRC, '..', file))).toBe(true);
    expect(HELPER.test(file)).toBe(true);
  });

  it('sees every kind of import that is left after the types', () => {
    const text = [
      "import a from './a';",
      "import './b';",
      "export * from './c';",
      "import {\n  d,\n  type D,\n} from './d';",
      "const e = () => import('./e');",
      "import type { F } from './f';",
      "import { type G } from './g';",
      "export type { H } from './h';",
    ].join('\n');
    expect(importsOf(text)).toEqual(['./a', './b', './c', './d', './e']);
  });

  it('follows them from a test to its helpers', () => {
    const { ways, packages } = modulesFrom(['app/api/account/history/route.test.ts']);
    expect(ways.get('core/store/fake-upstash.ts')).toEqual([
      'app/api/account/history/route.test.ts',
      'test/account-fixtures.ts',
      'core/store/fake-upstash.ts',
    ]);
    expect(packages.has('vitest')).toBe(true);
  });
});
