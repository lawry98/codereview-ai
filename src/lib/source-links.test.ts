import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { formatTargetLabel, targetUrl as coreTargetUrl } from '@/core/github/url';
import type { ReviewTarget } from '@/core/source/types';
import { fileHref, linesHref, targetLabel, targetUrl, usesPathHash } from '@/lib/source-links';

const PR: ReviewTarget = { kind: 'github_pr', owner: 'acme', repo: 'projects-api', number: 42 };
const REPO: ReviewTarget = { kind: 'github_repo', owner: 'acme', repo: 'projects-api', ref: null };
const BRANCH: ReviewTarget = { ...REPO, ref: 'feat/tokens #2' };
const DEMO: ReviewTarget = { kind: 'demo', slug: 'js-jwt-decode' };
const PATH = 'src/middleware/auth.js';
const HASH = createHash('sha256').update(PATH).digest('hex');
const SHA = '3f2a9c41d0b7e6583a1c4d9e2f70b8865d1ac394';

describe('targets', () => {
  it('are named and linked as everywhere else', () => {
    for (const target of [PR, REPO, BRANCH, DEMO]) {
      expect(targetLabel(target)).toBe(formatTargetLabel(target));
      if (target.kind !== 'demo') expect(targetUrl(target)).toBe(coreTargetUrl(target));
    }
  });
});

describe('repository links', () => {
  it('opens the file at the reviewed ref, or at HEAD', () => {
    expect(fileHref(REPO, PATH)).toBe('https://github.com/acme/projects-api/blob/HEAD/src/middleware/auth.js');
    expect(fileHref(BRANCH, PATH)).toBe('https://github.com/acme/projects-api/blob/feat/tokens%20%232/src/middleware/auth.js');
  });

  it('adds the lines', () => {
    const base = 'https://github.com/acme/projects-api/blob/HEAD/src/middleware/auth.js';
    expect(linesHref(REPO, PATH, 23, 28)).toBe(`${base}#L23-L28`);
    expect(linesHref(REPO, PATH, 23, null)).toBe(`${base}#L23`);
    expect(linesHref(REPO, PATH, 23, 23)).toBe(`${base}#L23`);
    expect(linesHref(REPO, PATH, 23, 5)).toBe(`${base}#L23`);
    expect(linesHref(REPO, PATH, null, null)).toBe(base);
    expect(linesHref(REPO, PATH, null, 9)).toBe(base);
    // The hash is for pull requests only.
    expect(linesHref(REPO, PATH, 23, 28, { pathHash: HASH })).toBe(`${base}#L23-L28`);
  });

  it('encodes every path segment', () => {
    expect(fileHref(REPO, 'app/[id]/a b?#%.tsx')).toBe(
      'https://github.com/acme/projects-api/blob/HEAD/app/%5Bid%5D/a%20b%3F%23%25.tsx',
    );
    expect(fileHref(REPO, '"><script>.js')).toBe('https://github.com/acme/projects-api/blob/HEAD/%22%3E%3Cscript%3E.js');
  });

  it.each(['../../../evil/repo/blob/HEAD/x.js', 'src/../../..', './a.js', '/etc/passwd', 'a//b.js', '', '..', '\ud800.js'])(
    'gives %j no link: it is not a path inside the repository',
    (path) => {
      expect(fileHref(REPO, path)).toBeNull();
      expect(linesHref(REPO, path, 1, 2)).toBeNull();
    },
  );
});

describe('pull request links', () => {
  const files = 'https://github.com/acme/projects-api/pull/42/files';

  it('opens "Files changed", at the lines once the path is hashed', () => {
    expect(fileHref(PR, PATH)).toBe(files);
    expect(linesHref(PR, PATH, 23, 28)).toBe(files);
    expect(linesHref(PR, PATH, 23, 28, { pathHash: HASH })).toBe(`${files}#diff-${HASH}R23-R28`);
    expect(linesHref(PR, PATH, 23, null, { pathHash: HASH })).toBe(`${files}#diff-${HASH}R23`);
    expect(linesHref(PR, PATH, null, null, { pathHash: HASH })).toBe(`${files}#diff-${HASH}`);
  });

  it('ignores anything that is not a SHA-256 hash', () => {
    for (const hash of ['', 'abc', `${HASH}x`, HASH.toUpperCase(), '"><script>']) {
      expect(linesHref(PR, PATH, 23, 28, { pathHash: hash })).toBe(files);
    }
  });

  it('ignores lines that are not line numbers', () => {
    expect(linesHref(PR, PATH, 0, 4, { pathHash: HASH })).toBe(`${files}#diff-${HASH}`);
    expect(linesHref(PR, PATH, 1.5, null, { pathHash: HASH })).toBe(`${files}#diff-${HASH}`);
    expect(linesHref(PR, PATH, 3, Number.NaN, { pathHash: HASH })).toBe(`${files}#diff-${HASH}R3`);
  });
});

describe('links to the reviewed commit', () => {
  const blob = `https://github.com/acme/projects-api/blob/${SHA}/src/middleware/auth.js`;

  it.each([
    ['a pull request', PR],
    ['a repository', REPO],
    ['a branch', BRANCH],
  ])('opens the file of %s as it was reviewed, whatever was pushed since', (_, target) => {
    expect(fileHref(target, PATH, { headSha: SHA })).toBe(blob);
    expect(linesHref(target, PATH, 23, 28, { headSha: SHA })).toBe(`${blob}#L23-L28`);
    expect(linesHref(target, PATH, 23, null, { headSha: SHA, pathHash: HASH })).toBe(`${blob}#L23`);
    expect(linesHref(target, PATH, null, null, { headSha: SHA })).toBe(blob);
    expect(usesPathHash(target, { headSha: SHA })).toBe(false);
  });

  it('takes the longer ids of a SHA-256 repository, and nothing that is no commit id', () => {
    expect(fileHref(PR, PATH, { headSha: HASH })).toBe(blob.replace(SHA, HASH));
    for (const headSha of [null, undefined, '', 'main', SHA.slice(1), SHA.toUpperCase(), `${SHA}/../..`]) {
      expect(fileHref(PR, PATH, { headSha })).toBe('https://github.com/acme/projects-api/pull/42/files');
      expect(fileHref(REPO, PATH, { headSha })).toBe(fileHref(REPO, PATH));
      expect(usesPathHash(PR, { headSha })).toBe(true);
    }
  });

  it('goes to the old lines of a deleted file, which that commit does not have', () => {
    const files = 'https://github.com/acme/projects-api/pull/42/files';
    const deleted = { headSha: SHA, removed: true };
    expect(usesPathHash(PR, deleted)).toBe(true);
    expect(fileHref(PR, PATH, deleted)).toBe(files);
    expect(linesHref(PR, PATH, 3, 9, { ...deleted, pathHash: HASH })).toBe(`${files}#diff-${HASH}L3-L9`);
    expect(linesHref(PR, PATH, null, null, { ...deleted, pathHash: HASH })).toBe(`${files}#diff-${HASH}`);
  });

  it('encodes odd paths and refuses those that are none', () => {
    expect(fileHref(PR, 'app/[id]/a b?#%.tsx', { headSha: SHA })).toBe(
      `https://github.com/acme/projects-api/blob/${SHA}/app/%5Bid%5D/a%20b%3F%23%25.tsx`,
    );
    expect(fileHref(PR, 'docs/\u202egpj.exe', { headSha: SHA })).toContain('/docs/%E2%80%AEgpj.exe');
    for (const path of ['../../../evil/repo', 'a//b.js', '/etc/passwd', './a.js', '\ud800.js']) {
      expect(linesHref(PR, path, 1, 2, { headSha: SHA })).toBeNull();
    }
  });
});

describe('demos', () => {
  it('have no page on GitHub', () => {
    expect(fileHref(DEMO, PATH)).toBeNull();
    expect(fileHref(DEMO, PATH, { headSha: SHA })).toBeNull();
    expect(usesPathHash(DEMO)).toBe(false);
    expect(linesHref(DEMO, PATH, 23, 28, { pathHash: HASH })).toBeNull();
  });
});
