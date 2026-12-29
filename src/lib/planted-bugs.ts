import type { SourceMark } from '@/components/source/SourcePane';
import type { DemoExampleSummary } from '@/core/demo/schema';
import type { FindingView } from '@/lib/review-model';

/** One planted bug as the list of examples gives it: never the evidence of the answer key. */
export type PlantedBug = DemoExampleSummary['bugs'][number];

/** The planted bugs of the example under review. */
export interface PlantedBugs {
  count: number;
  /** How many of them the finished review found, where that is known before the bugs are. */
  found?: number;
  /** Null while they are not loaded. */
  bugs: readonly PlantedBug[] | null;
  /** They could not be loaded. */
  failed?: boolean;
  /** Somebody asked which ones: time to load them. */
  onOpen?: () => void;
}

/** The planted bugs as brackets in the source pane. */
export function plantedMarks(bugs: readonly PlantedBug[]): SourceMark[] {
  return bugs.map(({ id, file, startLine, endLine, severity }) => ({ id, file, line: startLine, endLine, severity }));
}

/**
 * The finding that reported each planted bug, by bug id; a bug that was missed has none. It is the rule the evals score
 * with, so a demo and `/evals` never disagree. Loaded on demand: the rule comes with the schema of whole eval results.
 */
export async function matchPlantedBugs(
  bugs: readonly PlantedBug[],
  kept: readonly FindingView[],
): Promise<ReadonlyMap<string, string>> {
  const { scoreCase } = await import('@/core/evals/match');
  const { matches } = scoreCase(
    kept.map((view) => view.finding),
    { bugs },
  );
  return new Map(matches.map(({ bugId, findingId }) => [bugId, findingId]));
}
