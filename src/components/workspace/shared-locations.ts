import { findingHeadline } from '@/core/review/title';
import { fileName } from '@/lib/format';
import type { FindingView } from '@/lib/review-model';

/**
 * Locations with more of the path, by finding, for those that a list could not tell apart: the same headline, file name
 * and line in different folders. `api/index.ts:12` and `web/index.ts:12`, or `api/…/index.ts:12` when the folders that
 * differ are further up.
 */
export function sharedLocations(findings: readonly FindingView[]): ReadonlyMap<string, string> {
  const alike = new Map<string, FindingView[]>();
  for (const view of findings) {
    const { file, line } = view.finding;
    if (file === null) continue;
    const key = JSON.stringify([findingHeadline(view.finding), fileName(file), line]);
    const group = alike.get(key);
    if (group === undefined) alike.set(key, [view]);
    else group.push(view);
  }

  const locations = new Map<string, string>();
  for (const group of alike.values()) {
    const paths = [...new Set(group.flatMap(({ finding }) => finding.file ?? []))];
    if (paths.length < 2) continue;
    const short = shortPaths(paths);
    for (const { finding } of group) {
      const path = short.get(finding.file ?? '');
      if (path !== undefined) locations.set(finding.id, finding.line === null ? path : `${path}:${finding.line}`);
    }
  }
  return locations;
}

/** The end of each path, as long as it takes for all of them to differ. The folders they share stay out. */
function shortPaths(paths: readonly string[]): ReadonlyMap<string, string> {
  const segments = paths.map((path) => path.split('/'));
  const longest = Math.max(...segments.map(({ length }) => length));
  for (let count = 2; count < longest; count += 1) {
    const ends = segments.map((parts) => parts.slice(-count));
    if (new Set(ends.map((end) => end.join('/'))).size < paths.length) continue;
    const cut = ends.map((end) => (end.length > 2 ? [end[0], '…', end[end.length - 1]] : end).join('/'));
    const best = new Set(cut).size === paths.length ? cut : ends.map((end) => end.join('/'));
    return new Map(paths.map((path, index) => [path, best[index]]));
  }
  return new Map(paths.map((path) => [path, path]));
}
