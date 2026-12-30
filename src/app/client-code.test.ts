/**
 * What a page needs in the browser before anybody asks for more. A value imported from a schema module, by a component of
 * the page or by anything it imports, would bring the whole schema library along for a list of names. The library is for
 * what comes from a server while the page is open: the start page needs it, a page that only shows results does not.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('../', import.meta.url));
const IMPORT = /^(?:import|export)\s+(?!type\b)(?:([^;'"]*?)\bfrom\s+)?['"]([^'"]+)['"]/gm;
/** `{ type A, type B }`: nothing is left of it either. */
const ONLY_TYPES = /^\{(?:\s*type\s+[^,}]+,?)+\s*\}\s*$/;

/** Packages reached from a module of the app through imports that stay after the types are gone, each with its way. */
function packagesFrom(entry: string): Map<string, string[]> {
  const packages = new Map<string, string[]>();
  const seen = new Set<string>();
  const visit = (file: string, way: string[]) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const [, names = '', name] of readFileSync(file, 'utf8').matchAll(IMPORT)) {
      if (ONLY_TYPES.test(names)) continue;
      const base = name.startsWith('@/') ? SRC + name.slice(2) : name.startsWith('.') ? new URL(name, `file://${file}`).pathname : null;
      if (base === null) {
        if (!packages.has(name)) packages.set(name, [...way, name]);
        continue;
      }
      const next = [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find((path) => existsSync(path));
      if (next !== undefined) visit(next, [...way, name]);
    }
  };
  visit(SRC + entry, [entry]);
  return packages;
}

describe('what a page sends to the browser at first', () => {
  it.each([
    ['/evals', 'components/evals/CaseTable.tsx'],
    ['/evals', 'components/review/CodeBlock.tsx'],
    ['/r/[id]', 'components/RunReplay.tsx'],
    ['/reviews', 'components/account/reviews/ReviewsPage.tsx'],
    ['/pulls', 'components/account/pulls/PullsPage.tsx'],
    ['/settings', 'components/account/settings/SettingsPage.tsx'],
    ['/sign-in', 'components/account/SignInPanel.tsx'],
  ])('%s does not hold the schema library (%s)', (_page, entry) => {
    const packages = packagesFrom(entry);
    expect(packages.get('react')).toBeDefined();
    expect(packages.get('zod')).toBeUndefined();
  });

  it('would find the library where it is', () => {
    expect(packagesFrom('components/ByokPanel.tsx').get('zod')).toBeDefined();
  });
});
