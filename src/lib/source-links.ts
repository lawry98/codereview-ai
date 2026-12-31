/**
 * Links from a finding to its lines on github.com. Pure and client-safe; nothing here contacts the network.
 *
 * Paths come from the model and the reviewed repository, so they are untrusted: every segment is encoded, and a path
 * that could walk out of the repository (`..`) or is not a plain relative path gets no link at all.
 */
import { COMMIT_ID_PATTERN } from '@/core/patterns';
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

/** What is known about the reviewed revision of a file. */
export interface FileRevision {
  /** The reviewed commit. Without it, or when it is no commit id, a link goes to the newest version. */
  headSha?: string | null;
  /** The change deletes the file, so the reviewed commit does not have it. */
  removed?: boolean;
}

/** The commit or branch whose copy of the file a link opens; null when only the pull request's own page can show it. */
function blobRef(target: GitHubTarget, { headSha, removed = false }: FileRevision): string | null {
  if (!removed && headSha != null && COMMIT_ID_PATTERN.test(headSha)) return headSha;
  if (target.kind === 'github_pr') return null;
  return target.ref === null ? 'HEAD' : encodeRef(target.ref);
}

/** Whether `linesHref` can use the hash of the path: only for a file that has no page of its own. */
export function usesPathHash(target: ReviewTarget, revision: FileRevision = {}): boolean {
  return target.kind !== 'demo' && blobRef(target, revision) === null;
}

/**
 * The page that shows a file as it was reviewed: its blob at the reviewed commit. A repository without that commit gives
 * the blob at the reviewed ref, a pull request without it "Files changed", and so does a file it deletes. Null for demos.
 */
export function fileHref(target: ReviewTarget, path: string, revision: FileRevision = {}): string | null {
  if (target.kind === 'demo') return null;
  const ref = blobRef(target, revision);
  if (ref === null) return `${targetUrl(target)}/files`;
  const encoded = encodePath(path);
  return encoded === null ? null : `https://github.com/${target.owner}/${target.repo}/blob/${ref}/${encoded}`;
}

/**
 * The same page at a finding's lines. "Files changed" needs `pathHash` for that (`sha256` of the path, computed in the
 * browser); until it is known, or when it is not a hash, the link is the plain page.
 */
export function linesHref(
  target: ReviewTarget,
  path: string,
  line: number | null,
  endLine: number | null,
  { pathHash, ...revision }: FileRevision & { pathHash?: string } = {},
): string | null {
  const href = fileHref(target, path, revision);
  if (href === null) return null;
  if (!usesPathHash(target, revision)) return isLine(line) ? `${href}#${lineAnchor('L', line, endLine)}` : href;
  if (pathHash === undefined || !PATH_HASH.test(pathHash)) return href;
  // The left side of that page holds the old lines, and a deleted file has no others.
  const side = revision.removed ? 'L' : 'R';
  return `${href}#diff-${pathHash}${isLine(line) ? lineAnchor(side, line, endLine) : ''}`;
}
