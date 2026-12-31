'use client';

import Link from 'next/link';

import ChoiceRows, { ChoiceRowsSkeleton } from '@/components/account/ChoiceRows';
import { periodText } from '@/components/account/reviews/chart-text';
import { reviewsText } from '@/components/account/reviews/review-text';
import SimulatedNote from '@/components/review/SimulatedNote';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { tabClasses } from '@/components/ui/tab-classes';
import { HISTORY_DAYS } from '@/core/account/limits';
import { type Dashboard, type Period, PERIODS, totalFindings } from '@/lib/dashboard';
import { formatCost, formatNumber, pluralise } from '@/lib/format';
import { daysAsMonths } from '@/lib/relative-time';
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

/** Without values only the names, for as long as those load. */
function FigureList({ values }: { values: { reviews: number; findings: number; handled: number } | null }) {
  const named = (count: number | undefined, word: string) => (count === 1 ? word : `${word}s`);
  const figures = [
    { label: named(values?.reviews, 'review'), value: values?.reviews },
    { label: named(values?.findings, 'finding'), value: values?.findings },
    { label: 'handled', value: values?.handled },
  ];
  return (
    <dl aria-label="In this period" className={cn(EDGES, 'mt-4 flex flex-wrap gap-x-7 gap-y-2')}>
      {figures.map(({ label, value }) => (
        <div key={label} className="flex flex-col-reverse">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="text-xl font-semibold">
            {value === undefined ? <Skeleton className="h-7 w-10" /> : formatNumber(value)}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** The figures of the period, what they leave out, and the repositories. */
export function PeriodFigures({
  dashboard,
  repository,
  shareLinkDays,
  onRepositoryChange,
}: {
  dashboard: Dashboard;
  repository: string | null;
  /** How long a review can be opened. */
  shareLinkDays: number;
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
          reviews,
          findings: totalFindings(dashboard),
          handled: dashboard.resolved + dashboard.dismissed,
        }}
      />
      <p className={cn(EDGES, 'mt-2.5 pb-5 text-sm text-muted-foreground')}>
        {notes.join(' ')}
        {dashboard.unavailable > 0 && <span className="max-lg:hidden"> {howLongTheyLast(shareLinkDays)}</span>}
      </p>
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

/** Why some rows lead nowhere. In one column it stands below the list, near those rows, and the list starts higher. */
export const howLongTheyLast = (shareLinkDays: number): string =>
  `Reviews stay in this list for ${daysAsMonths(HISTORY_DAYS)} and can be opened for ${pluralise(shareLinkDays, 'day')}.`;

/** The sentences that apply, each one about something that the figures alone would get wrong. */
function notesOf({ reviews, cost, failed, stoppedEarly, simulatedLeftOut }: Dashboard): string[] {
  if (reviews === 0) return [];
  return [
    cost !== null &&
      `${formatCost(cost.usd)} at list price${cost.known < cost.of ? ` for ${cost.known} of ${reviewsText(cost.of)}` : ''}.`,
    failed > 0 && `${reviewsText(failed)} failed.`,
    stoppedEarly > 0 && `${reviewsText(stoppedEarly)} stopped early and may be incomplete.`,
    simulatedLeftOut > 0 &&
      `${simulatedLeftOut} simulated ${simulatedLeftOut === 1 ? 'review is' : 'reviews are'} listed but not counted.`,
    'Handled means you resolved or dismissed it.',
  ].filter((note) => note !== false);
}

/** The same while the reviews load. Put it in `Loading`. */
export function PeriodFiguresSkeleton() {
  return (
    <>
      <FigureList values={null} />
      {/* As many lines of text as a longer history has, so the list below them in one column stays where it is. */}
      <div className={cn(EDGES, 'mt-2.5 pb-5 text-sm')}>
        {['', 'md:max-lg:hidden', 'pr-[50%]'].map((line) => (
          <div key={line} className={cn('flex h-[1lh] items-center', line)}>
            <Skeleton className="h-3.5 w-full" />
          </div>
        ))}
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
