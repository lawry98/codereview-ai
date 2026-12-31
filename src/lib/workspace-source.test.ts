import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { RunRecordingSchema, type RunRecording } from '@/core/runs/recording';
import { ReviewedSourceSchema } from '@/core/source/reviewed';
import type { DemoSourceFile } from '@/lib/demo-source';
import { fileRows } from '@/lib/source-rows';
import { hasDiff, reviewedFiles, savedSource, type WorkspaceSource } from '@/lib/workspace-source';
import { reviewedSource, RICH_FINDINGS, singleRun } from '@/test/run-fixtures';

const PR = { kind: 'github_pr', owner: 'acme', repo: 'projects-api', number: 42 } as const;
const github = (overrides: Partial<Extract<WorkspaceSource, { kind: 'github' }>> = {}): WorkspaceSource => ({
  kind: 'github',
  target: PR,
  reviewed: reviewedSource(),
  ...overrides,
});

function recording(overrides: Partial<RunRecording> = {}): RunRecording {
  return RunRecordingSchema.parse({
    v: 1,
    id: 'rec_1',
    createdAt: '2026-12-20T09:30:00.000Z',
    expiresAt: null,
    target: PR,
    label: 'acme/projects-api#42',
    provider: 'anthropic',
    model: 'claude-opus-5-5',
    simulated: false,
    events: singleRun(),
    ...overrides,
  });
}

describe('reviewedFiles', () => {
  it('gives the pane every file in order, without its full text', () => {
    const reviewed = reviewedSource();
    const files = reviewedFiles(reviewed);
    expect(files.map(({ path }) => path)).toEqual(reviewed.files.map(({ path }) => path));
    for (const [index, file] of files.entries()) expect(file).toEqual({ ...reviewed.files[index], head: null });
  });
});

describe('hasDiff', () => {
  it('needs at least one patch from GitHub', () => {
    expect(hasDiff(github())).toBe(true);
    expect(hasDiff(github({ reviewed: null }))).toBe(false);
    expect(hasDiff(github({ reviewed: reviewedSource({ files: [] }) }))).toBe(false);
    const files = reviewedSource().files.filter(({ patch }) => patch === null);
    expect(files.length).toBeGreaterThan(0);
    expect(hasDiff(github({ reviewed: reviewedSource({ files }) }))).toBe(false);
  });

  it('is about GitHub only', () => {
    for (const kind of ['files-loading', 'files-error', 'none'] as const) expect(hasDiff({ kind })).toBe(false);
    expect(hasDiff({ kind: 'files', files: [] })).toBe(false);
  });
});

describe('savedSource', () => {
  const files: DemoSourceFile[] = [];

  it('uses the files of a demo', () => {
    const demo = recording({ target: { kind: 'demo', slug: 'ts-sql-injection' } });
    const source = savedSource(demo, files);
    expect(source).toEqual({ kind: 'files', files });
    expect(source.kind === 'files' && source.files).toBe(files);
  });

  it('uses the diff that was saved with a GitHub review', () => {
    const source = reviewedSource();
    expect(savedSource(recording({ source }), null)).toEqual({ kind: 'github', target: PR, reviewed: source });
    expect(savedSource(recording(), null)).toEqual({ kind: 'github', target: PR, reviewed: null });
  });

  it('has nothing for a review without a target, and for a demo that is gone', () => {
    expect(savedSource(recording({ target: null }), null)).toEqual({ kind: 'none' });
    expect(savedSource(recording({ target: { kind: 'demo', slug: 'gone' } }), null)).toEqual({ kind: 'none' });
  });
});

describe('the reviewed source for tests', () => {
  /** Numbers of the lines that a file's diff shows of the new version. */
  const linesOf = (path: string | null) => {
    const file = reviewedFiles(reviewedSource()).find((entry) => entry.path === path);
    if (file === undefined) throw new Error(`no such file: ${path}`);
    return fileRows(file).rows.flatMap(({ type, line }) => (type === 'del' ? [] : [line]));
  };

  it('is valid, and its hunks give the lines the findings are about', () => {
    expect(ReviewedSourceSchema.parse(reviewedSource())).toEqual(reviewedSource());
    for (const id of ['f1', 'f3', 'f4', 'f7'] as const) {
      const { file, line, endLine } = RICH_FINDINGS[id];
      expect(linesOf(file), id).toEqual(expect.arrayContaining([line, endLine ?? line]));
    }
    for (const id of ['f2', 'f5'] as const) {
      const { file, endLine, line } = RICH_FINDINGS[id];
      expect(linesOf(file), id).not.toContain(endLine ?? line);
    }
    const paths = reviewedSource().files.map(({ path }) => path);
    expect(paths).toContain(RICH_FINDINGS.f8.file);
    expect(paths).not.toContain(RICH_FINDINGS.f6.file);
  });
});

it('brings no schema library along', () => {
  for (const name of ['workspace-source', 'source-file']) {
    const text = readFileSync(fileURLToPath(new URL(`./${name}.ts`, import.meta.url)), 'utf8');
    const imports = text.match(/^import .*$/gm) ?? [];
    expect(imports.filter((line) => !line.startsWith('import type '))).toEqual([]);
  }
});
