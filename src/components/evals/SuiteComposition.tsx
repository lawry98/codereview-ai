/** What the benchmark contains: counts from the cases and their answer keys, not results. */
import Link from 'next/link';

import { Button } from '@/components/ui/button';
import type { SuiteSummary } from '@/core/evals/schema';
import { FINDING_CATEGORIES } from '@/core/review/schema';
import { CATEGORY_CONFIG } from '@/lib/categories';
import { SUPPORTED_LANGUAGES } from '@/types';

const CASES_URL = 'https://github.com/lawry98/codereview-ai/tree/HEAD/evals';

/** The languages the suite has cases in. */
export function suiteLanguages(suite: SuiteSummary): { key: string; label: string; count: number }[] {
  return SUPPORTED_LANGUAGES.flatMap(({ value, label }) => {
    const count = suite.byLanguage[value] ?? 0;
    return count > 0 ? [{ key: value, label, count }] : [];
  });
}

export default function SuiteComposition({ suite }: { suite: SuiteSummary }) {
  const languages = suiteLanguages(suite);
  const categories = FINDING_CATEGORIES.flatMap((category) => {
    const count = suite.byCategory[category];
    return count > 0 ? [{ key: category, label: CATEGORY_CONFIG[category].label, count }] : [];
  });
  const buggy = suite.caseCount - suite.cleanCount;

  return (
    <div className="space-y-6" data-testid="eval-suite">
      <div className="max-w-[74ch] space-y-2 text-foreground-soft">
        <p>
          The suite has {suite.caseCount} cases: {suite.demoCount} reused from the demo examples and {suite.evalCount}{' '}
          written for the benchmark. Each is one small pull request. {buggy} cases have planted bugs ({suite.bugCount}{' '}
          planted bugs in total) and {suite.cleanCount} are clean, some of them decoys that look like a classic bug but
          are correct. The cases cover {languages.length} languages.
        </p>
        <p>
          You can read the demo cases on the{' '}
          <Button asChild variant="link">
            <Link href="/">start page</Link>
          </Button>
          , and every case with its answer key{' '}
          <Button asChild variant="link">
            <a href={CASES_URL} target="_blank" rel="noopener noreferrer">
              on GitHub<span className="sr-only">, in a new tab</span>
            </a>
          </Button>
          .
        </p>
      </div>
      <div className="grid gap-x-12 gap-y-7 md:@min-[34rem]:grid-cols-2">
        <CountList title="Cases by language" note="A case can list more than one language." items={languages} />
        <CountList title="Planted bugs by category" items={categories} />
      </div>
    </div>
  );
}

function CountList({
  title,
  note,
  items,
}: {
  title: string;
  note?: string;
  items: { key: string; label: string; count: number }[];
}) {
  const ranked = [...items].sort((a, b) => b.count - a.count);
  const most = Math.max(1, ...items.map((item) => item.count));
  return (
    <div className="min-w-0 text-sm">
      <h3 className="font-semibold">{title}</h3>
      <ul className="mt-2">
        {ranked.map((item) => (
          <li
            key={item.key}
            className="grid grid-cols-[minmax(0,7rem)_1.5rem_minmax(0,1fr)] items-center gap-x-3 border-t border-border py-1.5"
          >
            <span className="[overflow-wrap:anywhere]">{item.label}</span>
            <span className="text-right font-semibold">{item.count}</span>
            {/* Against the longest one, not a whole: these are amounts, not shares. */}
            <span aria-hidden className="flex h-1.5">
              <span className="rounded-r-sm bg-foreground-soft forced-colors:bg-[CanvasText]" style={{ flex: `${item.count} 1 0` }} />
              <span style={{ flex: `${most - item.count} 1 0` }} />
            </span>
          </li>
        ))}
      </ul>
      {note && <p className="mt-2 text-muted-foreground">{note}</p>}
    </div>
  );
}
