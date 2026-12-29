/**
 * The case table and the code block are all that /evals itself sends to the browser. A value imported from a schema
 * module, by them or by anything they import, would bring the whole schema library along for a list of names.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('../../', import.meta.url));
const IMPORT = /^(?:import|export)\s+(?!type\b)(?:[^;'"]*?\bfrom\s+)?['"]([^'"]+)['"]/gm;

/** Packages reached from a module of the app through imports that stay after the types are gone, each with its way. */
function packagesFrom(entry: string): Map<string, string[]> {
  const packages = new Map<string, string[]>();
  const seen = new Set<string>();
  const visit = (file: string, way: string[]) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const [, name] of readFileSync(file, 'utf8').matchAll(IMPORT)) {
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

describe('what /evals sends to the browser', () => {
  it('does not hold the schema library', () => {
    for (const entry of ['components/evals/CaseTable.tsx', 'components/review/CodeBlock.tsx']) {
      const packages = packagesFrom(entry);
      expect(packages.get('react')).toBeDefined();
      expect(packages.get('zod')).toBeUndefined();
    }
    // The walk itself finds it where it is.
    expect(packagesFrom('types/index.ts').get('zod')).toBeDefined();
  });
});
