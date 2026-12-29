/**
 * Links from a finding to its lines on github.com. Pure and client-safe; nothing here contacts the network.
 *
 * Paths come from the model and the reviewed repository, so they are untrusted: every segment is encoded, and a path
 * that could walk out of the repository (`..`) or is not a plain relative path gets no link at all.
 */
import type { GitHubTarget, ReviewTarget } from '@/core/source/types';

/**
 * `formatTargetLabel` and `targetUrl` of `@/core/github/url`, for screens that only show a target. Core's come with the
 * parser for what a visitor enters, and so with the schema library.
 */
export function targetLabel(target: ReviewTarget): string {
  switch (target.kind) {
    case 'demo':
      return `demo/${target.slug}`;
    case 'github_pr':
      return `${target.owner}/${target.repo}#${target.number}`;
    case 'github_repo':
      return `${target.owner}/${target.repo}${target.ref === null ? '' : `@${target.ref}`}`;
  }
}

export function targetUrl(target: GitHubTarget): string {
  const repository = `https://github.com/${target.owner}/${target.repo}`;
  if (target.kind === 'github_pr') return `${repository}/pull/${target.number}`;
  return target.ref === null ? repository : `${repository}/tree/${encodeRef(target.ref)}`;
}

const encodeRef = (ref: string) => ref.split('/').map(encodeURIComponent).join('/');

/** The hex SHA-256 of a file's path: GitHub's anchor for that file on a pull request's "Files changed" page. */
const PATH_HASH = /^[0-9a-f]{64}$/;

/** Each path segment percent-encoded, or null for a path that must not become a link. */
function encodePath(path: string): string | null {
  const segments = path.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return null;
  try {
    return segments.map(encodeURIComponent).join('/');
  } catch {
    // A lone surrogate: not a path GitHub could have.
    return null;
  }
}

function isLine(line: number | null): line is number {
  return line !== null && Number.isInteger(line) && line >= 1;
}

/** `23`, or the two ends of a range (`endLine` counts only when it comes after `line`). */
function lineAnchor(prefix: 'L' | 'R', line: number, endLine: number | null): string {
  return isLine(endLine) && endLine > line ? `${prefix}${line}-${prefix}${endLine}` : `${prefix}${line}`;
}

/**
 * The page that shows a file: its blob at the reviewed ref for a repository run, "Files changed" for a pull request
 * (no head revision is known, so there is no blob to link to). Null for demos.
 */
export function fileHref(target: ReviewTarget, path: string): string | null {
  switch (target.kind) {
    case 'demo':
      return null;
    case 'github_pr':
      return `${targetUrl(target)}/files`;
    case 'github_repo': {
      const encoded = encodePath(path);
      if (encoded === null) return null;
      const repository = targetUrl({ ...target, ref: null });
      const ref = target.ref === null ? 'HEAD' : encodeRef(target.ref);
      return `${repository}/blob/${ref}/${encoded}`;
    }
  }
}

/**
 * The same page at a finding's lines. A pull request needs `pathHash` for that (`sha256` of the path, computed in the
 * browser); until it is known, or when it is not a hash, the link is the plain "Files changed" page.
 */
export function linesHref(
  target: ReviewTarget,
  path: string,
  line: number | null,
  endLine: number | null,
  pathHash?: string,
): string | null {
  const href = fileHref(target, path);
  if (href === null) return null;
  if (target.kind === 'github_pr') {
    if (pathHash === undefined || !PATH_HASH.test(pathHash)) return href;
    return `${href}#diff-${pathHash}${isLine(line) ? lineAnchor('R', line, endLine) : ''}`;
  }
  return isLine(line) ? `${href}#${lineAnchor('L', line, endLine)}` : href;
}
