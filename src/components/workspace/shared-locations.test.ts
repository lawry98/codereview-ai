import { describe, expect, it } from 'vitest';

import { sharedLocations } from '@/components/workspace/shared-locations';
import type { FindingView } from '@/lib/review-model';
import { makeFinding } from '@/test/run-fixtures';

/** Findings with the same words and line, one per path. */
function locationsOf(files: (string | null)[], change: (index: number) => object = () => ({})): (string | undefined)[] {
  const views = files.map((file, index) => ({
    finding: makeFinding({ id: `f${index}`, issue: 'The limit is not checked.', file, line: 12, ...change(index) }),
  })) as FindingView[];
  const locations = sharedLocations(views);
  return views.map((view) => locations.get(view.finding.id));
}

describe('sharedLocations', () => {
  it('adds the folder that tells two rows apart', () => {
    expect(locationsOf(['src/api/index.ts', 'src/web/index.ts'])).toEqual(['api/index.ts:12', 'web/index.ts:12']);
  });

  it('leaves out the folders in between that are the same', () => {
    expect(locationsOf(['packages/api/src/lib/index.ts', 'packages/web/src/lib/index.ts'])).toEqual([
      'api/…/index.ts:12',
      'web/…/index.ts:12',
    ]);
  });

  it('keeps them where the first folder alone is not enough', () => {
    expect(locationsOf(['a/x/i.ts', 'a/y/i.ts', 'b/x/i.ts'])).toEqual(['a/x/i.ts:12', 'a/y/i.ts:12', 'b/x/i.ts:12']);
  });

  it('gives whole paths when one is the end of another', () => {
    expect(locationsOf(['index.ts', 'src/index.ts'])).toEqual(['index.ts:12', 'src/index.ts:12']);
    expect(locationsOf(['lib/index.ts', 'src/lib/index.ts'])).toEqual(['lib/index.ts:12', 'src/lib/index.ts:12']);
  });

  it('does nothing for rows that already differ', () => {
    const paths = ['src/api/index.ts', 'src/web/index.ts'];
    expect(locationsOf(paths, (line) => ({ line: line + 1 }))).toEqual([undefined, undefined]);
    expect(locationsOf(paths, (index) => ({ issue: `Issue ${index}` }))).toEqual([undefined, undefined]);
    expect(locationsOf(['src/api/index.ts', 'src/web/main.ts'])).toEqual([undefined, undefined]);
    // The same place twice is no matter of the path.
    expect(locationsOf(['src/api/index.ts', 'src/api/index.ts'])).toEqual([undefined, undefined]);
    expect(locationsOf([null, null])).toEqual([undefined, undefined]);
  });

  it('needs no line', () => {
    expect(locationsOf(['src/api/index.ts', 'src/web/index.ts'], () => ({ line: null }))).toEqual([
      'api/index.ts',
      'web/index.ts',
    ]);
  });
});
