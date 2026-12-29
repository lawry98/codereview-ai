import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { formatTargetLabel, targetUrl as coreTargetUrl } from '@/core/github/url';
import type { ReviewTarget } from '@/core/source/types';
import { fileHref, linesHref, targetLabel, targetUrl } from '@/lib/source-links';

const PR: ReviewTarget = { kind: 'github_pr', owner: 'acme', repo: 'projects-api', number: 42 };
const REPO: ReviewTarget = { kind: 'github_repo', owner: 'acme', repo: 'projects-api', ref: null };
const BRANCH: ReviewTarget = { ...REPO, ref: 'feat/tokens #2' };
const DEMO: ReviewTarget = { kind: 'demo', slug: 'js-jwt-decode' };
const PATH = 'src/middleware/auth.js';
const HASH = createHash('sha256').update(PATH).digest('hex');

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
    expect(linesHref(REPO, PATH, 23, 28, HASH)).toBe(`${base}#L23-L28`);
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
    expect(linesHref(PR, PATH, 23, 28, HASH)).toBe(`${files}#diff-${HASH}R23-R28`);
    expect(linesHref(PR, PATH, 23, null, HASH)).toBe(`${files}#diff-${HASH}R23`);
    expect(linesHref(PR, PATH, null, null, HASH)).toBe(`${files}#diff-${HASH}`);
  });

  it('ignores anything that is not a SHA-256 hash', () => {
    for (const hash of ['', 'abc', `${HASH}x`, HASH.toUpperCase(), '"><script>']) {
      expect(linesHref(PR, PATH, 23, 28, hash)).toBe(files);
    }
  });

  it('ignores lines that are not line numbers', () => {
    expect(linesHref(PR, PATH, 0, 4, HASH)).toBe(`${files}#diff-${HASH}`);
    expect(linesHref(PR, PATH, 1.5, null, HASH)).toBe(`${files}#diff-${HASH}`);
    expect(linesHref(PR, PATH, 3, Number.NaN, HASH)).toBe(`${files}#diff-${HASH}R3`);
  });
});

describe('demos', () => {
  it('have no page on GitHub', () => {
    expect(fileHref(DEMO, PATH)).toBeNull();
    expect(linesHref(DEMO, PATH, 23, 28, HASH)).toBeNull();
  });
});
