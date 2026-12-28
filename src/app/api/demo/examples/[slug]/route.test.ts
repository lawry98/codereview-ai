import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { getDemoExample, listDemoExamples } from '@/core';
import { DemoSourceBodySchema, type DemoSourceBody } from '@/lib/demo-source';
import { getDemoSource } from '@/lib/demo-source.server';
import { demoSourceEndpoint } from '@/lib/run-protocol';

import * as route from './route';

const SLUGS = listDemoExamples().map((example) => example.slug);

async function callSource(slug: string) {
  const response = await route.GET(new Request(`http://localhost${demoSourceEndpoint(slug)}`), {
    params: Promise.resolve({ slug }),
  });
  const text = await response.text();
  return { response, text, body: JSON.parse(text) as DemoSourceBody };
}

const fileOf = (body: DemoSourceBody, path: string) => body.files.find((file) => file.path === path);
/** Every key used anywhere in a JSON value. */
function keysIn(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keysIn);
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, inner]) => [key, ...keysIn(inner)]);
}

describe('GET /api/demo/examples/[slug]', () => {
  it('is read-only, runs on Node and is rendered per request', () => {
    expect(route.runtime).toBe('nodejs');
    expect(route.dynamic).toBe('force-dynamic');
    expect(Object.keys(route).filter((name) => /^[A-Z]+$/.test(name))).toEqual(['GET']);
  });

  it('covers every bundled example', () => {
    expect(SLUGS).toHaveLength(6);
  });

  it.each(SLUGS)('%s: every head file as it is, and the diff of the changed ones', async (slug) => {
    const { response, body } = await callSource(slug);
    const example = getDemoExample(slug)!;

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/^application\/json/);
    expect(response.headers.get('cache-control')).toBe('public, max-age=300'); // same as the list
    expect(DemoSourceBodySchema.parse(body)).toEqual(body);
    expect(body).toEqual(getDemoSource(slug));
    expect(body.slug).toBe(slug);
    expect(body.pr).toEqual({ title: example.pr.title, description: example.pr.description });

    const paths = body.files.map((file) => file.path);
    expect(paths).toEqual([...new Set(paths)].sort());
    for (const [path, content] of Object.entries(example.files)) expect(fileOf(body, path)?.head).toBe(content);
    const changed = body.files.filter((file) => file.status !== 'unchanged');
    expect(changed.map(({ head, ...file }) => (void head, file))).toEqual(example.changedFiles);
    for (const file of changed) expect(file.head === null).toBe(file.status === 'removed');
    for (const file of body.files.filter((candidate) => candidate.status === 'unchanged')) {
      expect(file).toMatchObject({ previousPath: null, additions: 0, deletions: 0, patch: null });
      expect(file.head).not.toBeNull();
    }
  });

  it.each(SLUGS)('%s: never exposes the answer key', async (slug) => {
    const { text, body } = await callSource(slug);
    const { answerKey } = getDemoExample(slug)!;

    expect([...new Set(keysIn(body))].sort()).toEqual(
      ['additions', 'deletions', 'description', 'files', 'head', 'patch', 'path', 'pr', 'previousPath', 'slug', 'status', 'title'],
    );
    for (const name of ['answerKey', 'answer-key', 'evidence', 'neutral', 'bugs', 'bugCount', 'categories', 'explanation']) {
      expect(text).not.toContain(`"${name}"`);
    }
    // The text people wrote about the bugs. (`evidence` itself quotes the code, so it is in the files by design.)
    const written = [
      ...answerKey.bugs.flatMap((bug) => [bug.title, bug.explanation]),
      ...(answerKey.neutral ?? []).map((zone) => zone.reason),
    ];
    for (const sentence of written) expect(text).not.toContain(JSON.stringify(sentence).slice(1, -1));
    // Nor the file they come from.
    expect(body.files.some((file) => /answer-key|example\.json|pr\.diff/.test(file.path))).toBe(false);
  });

  it('shows a file verbatim, even one with text aimed at AI reviewers', async () => {
    const { body } = await callSource('js-jwt-decode');
    const path = 'src/middleware/auth.js';
    const onDisk = readFileSync(join(process.cwd(), 'demo/examples/js-jwt-decode/head', path), 'utf8');
    expect(fileOf(body, path)?.head).toBe(onDisk);
    expect(fileOf(body, path)).toMatchObject({ status: 'added', deletions: 0 });
  });

  it.each(['no-such-example', '', '../ts-sql-injection', 'demo-ts-sql-injection', '__proto__', 'constructor', 'TS-SQL-INJECTION'])(
    'answers 404 for %j, uncached',
    async (slug) => {
      const { response, text } = await callSource(slug);
      expect(response.status).toBe(404);
      expect(JSON.parse(text)).toEqual({ error: 'Demo example not found.' });
      expect(response.headers.get('cache-control')).toBe('no-store');
    },
  );
});

describe('DemoSourceBodySchema', () => {
  it('refuses a body with anything extra in it', () => {
    const body = getDemoSource('ts-sql-injection')!;
    expect(DemoSourceBodySchema.safeParse({ ...body, answerKey: { bugs: [] } }).success).toBe(false);
    expect(DemoSourceBodySchema.safeParse({ ...body, files: [{ ...body.files[0], evidence: 'x' }] }).success).toBe(false);
  });
});

describe('demoSourceEndpoint', () => {
  it('names one example under the list, encoded', () => {
    expect(demoSourceEndpoint('ts-sql-injection')).toBe('/api/demo/examples/ts-sql-injection');
    expect(demoSourceEndpoint('../x')).toBe('/api/demo/examples/..%2Fx');
  });
});
