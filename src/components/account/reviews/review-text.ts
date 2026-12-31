import type { HistoryItem } from '@/lib/account-protocol';
import { formatDate, pluralise } from '@/lib/format';

/** The names of the demo examples by slug, as the start page shows them. */
export type ExampleNames = Readonly<Record<string, string>>;

/** What was reviewed: `acme/web#7`, `acme/web`, or the name of an example. */
export function targetName({ target, label }: HistoryItem, examples: ExampleNames): string {
  return target.kind === 'demo' && Object.hasOwn(examples, target.slug) ? examples[target.slug] : label;
}

/** The first line of a row: the title of the pull request, else what was reviewed. */
export function rowTitle(item: HistoryItem, examples: ExampleNames): string {
  return item.title ?? targetName(item, examples);
}

export const handledOf = ({ resolved, dismissed }: HistoryItem): number => resolved + dismissed;

/** "acme/web#7, 29 Dec 2026" */
export function reviewName(item: HistoryItem, examples: ExampleNames): string {
  return `${targetName(item, examples)}, ${formatDate(item.createdAt)}`;
}

export const reviewsText = (count: number): string => pluralise(count, 'review');
