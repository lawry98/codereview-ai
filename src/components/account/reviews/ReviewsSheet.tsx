'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';

import ChoiceRows, { ChoiceRowsSkeleton } from '@/components/account/ChoiceRows';
import { periodText } from '@/components/account/reviews/chart-text';
import { reviewsText } from '@/components/account/reviews/review-text';
import SimulatedNote from '@/components/review/SimulatedNote';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { tabClasses } from '@/components/ui/tab-classes';
import { type Dashboard, type Period, PERIODS, totalFindings } from '@/lib/dashboard';
import { formatCost, formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';

const EDGES = 'px-5 max-md:px-4';
/** The value for all repositories: not empty, and no repository has it. */
const ALL = 'all';

/** The same switch as between the two ways to start a review. */
export function PeriodSwitch({ period, onChange }: { period: Period; onChange: (period: Period) => void }) {
  return (
    <div
      role="group"
      aria-label="Period"
      className={cn(EDGES, 'mt-2 flex min-h-[34px] shrink-0 flex-wrap gap-x-4 border-b border-border max-md:min-h-11 lg:mr-px')}
    >
      {(Object.keys(PERIODS) as Period[]).map((value) => (
        <button
          key={value}
          type="button"
          aria-pressed={value === period}
          data-period={value}
          data-label={periodText(value)}
          onClick={() => onChange(value)}
          className={cn(tabClasses, '-mb-px h-auto items-start px-0 outline-offset-2')}
        >
          {periodText(value)}
        </button>
      ))}
    </div>
  );
}

function FigureList({ values }: { values: Record<'reviews' | 'findings' | 'handled', ReactNode> }) {
  return (
    <dl aria-label="In this period" className={cn(EDGES, 'mt-4 flex flex-wrap gap-x-7 gap-y-2')}>
      {Object.entries(values).map(([label, value]) => (
        <div key={label} className="flex flex-col-reverse">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="text-xl font-semibold">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The figures of the period, what they leave out, and the repositories. */
export function PeriodFigures({
  dashboard,
  repository,
  onRepositoryChange,
}: {
  dashboard: Dashboard;
  repository: string | null;
  onRepositoryChange: (repository: string | null) => void;
}) {
  const { repositories, reviews, simulated } = dashboard;
  const notes = notesOf(dashboard);
  const listed = repositories.reduce((total, choice) => total + choice.reviews, 0);

  return (
    <>
      {simulated && <SimulatedNote kind="recorded" className={cn(EDGES, 'mt-4')} />}
      <FigureList
        values={{
          reviews: formatNumber(reviews),
          findings: formatNumber(totalFindings(dashboard)),
          handled: formatNumber(dashboard.resolved + dashboard.dismissed),
        }}
      />
      <p className={cn(EDGES, 'mt-2.5 pb-5 text-sm text-muted-foreground')}>{notes.join(' ')}</p>
      {(repositories.length > 1 || repository !== null) && (
        <div className="max-lg:pb-5">
          <h2 className={cn(EDGES, 'pb-2 text-sm font-semibold max-lg:hidden')}>Repositories</h2>
          <ChoiceRows
            listLabel="Repositories"
            label="Repository"
            choices={[
              { value: ALL, name: 'All repositories', fact: reviewsText(listed) },
              ...repositories.map((choice) => ({
                value: choice.key,
                name: choice.label,
                fact: reviewsText(choice.reviews),
              })),
            ]}
            value={repository ?? ALL}
            onChange={(value) => onRepositoryChange(value === ALL ? null : value)}
          />
        </div>
      )}
    </>
  );
}

/** The sentences that apply, each one about something that the figures alone would get wrong. */
function notesOf({ reviews, cost, failed, simulatedLeftOut }: Dashboard): string[] {
  if (reviews === 0) return [];
  return [
    cost !== null &&
      `${formatCost(cost.usd)} at list price${cost.known < cost.of ? ` for ${cost.known} of ${reviewsText(cost.of)}` : ''}.`,
    failed > 0 && `${reviewsText(failed)} failed.`,
    simulatedLeftOut > 0 &&
      `${simulatedLeftOut} simulated ${simulatedLeftOut === 1 ? 'review is' : 'reviews are'} listed but not counted.`,
    'Handled means you resolved or dismissed it.',
  ].filter((note) => note !== false);
}

/** The same while the reviews load. Put it in `Loading`. */
export function PeriodFiguresSkeleton() {
  const value = <Skeleton className="h-7 w-10" />;
  return (
    <>
      <FigureList values={{ reviews: value, findings: value, handled: value }} />
      <div className={cn(EDGES, 'mt-2.5 space-y-1 pb-5')}>
        <Skeleton className="h-3.5 w-full" />
        <Skeleton className="h-3.5 w-40" />
      </div>
      <div className="max-lg:pb-5">
        <Skeleton className="mx-5 mt-0.5 mb-2.5 h-3.5 w-24 max-lg:hidden" />
        <ChoiceRowsSkeleton />
      </div>
    </>
  );
}

/** For somebody without a review yet. */
export function FirstReview() {
  return (
    <div className={cn(EDGES, 'pb-5')}>
      <p className="mt-1 max-w-[62ch] text-base text-foreground-soft">Reviews you start while signed in are listed here.</p>
      <Button asChild size="field" className="mt-3.5 max-md:w-full">
        <Link href="/">Start a review</Link>
      </Button>
    </div>
  );
}
