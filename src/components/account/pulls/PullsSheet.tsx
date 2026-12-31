'use client';

import { ExternalLink } from 'lucide-react';
import Link from 'next/link';
import { type ReactNode, useId, useRef, useState } from 'react';

import ChoiceRows, { ChoiceRowsSkeleton } from '@/components/account/ChoiceRows';
import { changeUrl, repositoryName, repositoryUrl } from '@/components/account/pulls/repository';
import SearchField, { matchesSearch } from '@/components/account/SearchField';
import { AUTOMATIC_REVIEWS_NOTE } from '@/components/account/site-facts';
import TimeAgo from '@/components/account/TimeAgo';
import CreditsNotice from '@/components/CreditsNotice';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import type { ReviewMode } from '@/core/events';
import type { ConnectedRepository, RepositoriesBody } from '@/lib/account-protocol';
import { pluralise } from '@/lib/format';
import type { CreditsStatusBody } from '@/lib/run-protocol';
import { cn } from '@/lib/utils';

const EDGES = 'px-5 max-md:px-4';
/** From here on, a search is quicker than looking. */
const MANY_REPOSITORIES = 8;

export function Lead({ children }: { children: ReactNode }) {
  return <p className={cn(EDGES, 'mt-1 max-w-[62ch] text-base text-foreground-soft')}>{children}</p>;
}

/** A link to github.com, in a new tab. `alone`: it stands by itself, so it gets the touch area of a control. */
export function GitHubLink({ href, alone = false, children }: { href: string; alone?: boolean; children: ReactNode }) {
  return (
    <Button asChild variant="link" size={alone ? 'sm' : 'default'} className="whitespace-normal">
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children} <span className="sr-only">(opens in a new tab)</span>
        {alone && <ExternalLink aria-hidden />}
      </a>
    </Button>
  );
}

/** What a press on Review does, because it uses a free run at once. */
export function PullRunOptions({
  mode,
  onModeChange,
  credits,
  simulated,
}: {
  mode: ReviewMode;
  onModeChange: (mode: ReviewMode) => void;
  credits: CreditsStatusBody | null;
  /** The server has no AI provider. */
  simulated: boolean;
}) {
  const id = useId();
  return (
    <section
      aria-label="Run options"
      className="mx-5 mt-3.5 space-y-2 border-y border-border py-3 text-sm text-muted-foreground max-md:mx-4"
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <label htmlFor={id} className="font-semibold text-foreground">
            Multi-agent review
          </label>
          <p id={`${id}-note`}>Four specialists and a verifier. Slower.</p>
        </div>
        <Switch
          id={id}
          checked={mode === 'multi-agent'}
          onCheckedChange={(checked) => onModeChange(checked ? 'multi-agent' : 'single-agent')}
          aria-describedby={`${id}-note`}
        />
      </div>
      {/* Its line is kept while the number is not known. */}
      <div className="min-h-[1lh]">
        <CreditsNotice
          credits={credits}
          byokActive={false}
          exhausted={false}
          whenExhausted="Review opens the start page, where you can use your own API key."
        />
      </div>
      {/* Not "without your own key", as on the start page: here is no place for one. */}
      {simulated && <p>Results here are simulated.</p>}
    </section>
  );
}

/** The control that says which repository is in view: its row, or the menu in one column. */
export function chosenRepository(): HTMLElement | null {
  return document.querySelector('[data-repositories] :is([aria-pressed="true"], [role="combobox"])');
}

export function RepositoryChoice({
  body,
  now,
  selected,
  onChange,
}: {
  body: RepositoriesBody;
  now: number;
  selected: ConnectedRepository | null;
  onChange: (name: string) => void;
}) {
  const { repositories } = body;
  const [search, setSearch] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const found = repositories.filter((repository) => matchesSearch(search, repositoryName(repository)));
  const change = changeUrl(body);

  return (
    <div data-repositories className="pt-[18px] max-lg:pt-4 max-lg:pb-4">
      <h2 className={cn(EDGES, 'pb-2 text-sm font-semibold max-lg:hidden')}>Your repositories</h2>
      {/* In one column the repositories are a menu, which finds a name by its first letters. */}
      {repositories.length > MANY_REPOSITORIES && (
        <div className="mx-5 mb-2 max-lg:hidden">
          <SearchField
            ref={field}
            label="Search your repositories"
            placeholder="Search your repositories"
            value={search}
            onChange={setSearch}
          />
        </div>
      )}
      {found.length === 0 ? (
        <p className={cn(EDGES, 'border-y border-border py-3 text-sm text-muted-foreground lg:mr-px')}>
          No repository matches this search.{' '}
          <Button
            type="button"
            variant="link"
            onClick={() => {
              setSearch('');
              field.current?.focus();
            }}
          >
            Clear search
          </Button>
        </p>
      ) : (
        <ChoiceRows
          listLabel="Your repositories"
          label="Repository"
          choices={found.map((repository) => ({
            value: repositoryName(repository),
            name: repositoryName(repository),
            fact: repository.pushedAt === null ? undefined : <TimeAgo iso={repository.pushedAt} now={now} />,
          }))}
          value={selected === null ? null : repositoryName(selected)}
          onChange={onChange}
        />
      )}
      {/* In one column the other notes are at the end of the page, far below the link. */}
      {body.automaticReviews && (
        <p className={cn(EDGES, 'pt-2.5 text-sm text-muted-foreground lg:hidden')}>{AUTOMATIC_REVIEWS_NOTE}</p>
      )}
      {(selected !== null || change !== null) && (
        <p className={cn(EDGES, 'flex flex-wrap gap-x-4 gap-y-1 pt-2.5 text-sm lg:hidden')}>
          {selected !== null && (
            <GitHubLink href={repositoryUrl(selected)} alone>
              Open on GitHub
            </GitHubLink>
          )}
          {change !== null && (
            <GitHubLink href={change} alone>
              Change repositories
            </GitHubLink>
          )}
        </p>
      )}
    </div>
  );
}

/** Why a repository may be missing, and where to change that. */
export function RepositoryNotes({ body, className }: { body: RepositoriesBody; className?: string }) {
  const { hiddenPrivate, truncated, installations, automaticReviews } = body;
  const suspended = installations.filter((installation) => installation.suspended);
  const active = installations.filter((installation) => !installation.suspended);
  return (
    <div className={cn('space-y-1.5 text-sm text-muted-foreground', className)}>
      {hiddenPrivate > 0 && (
        <p>
          {pluralise(hiddenPrivate, 'private repository is', 'private repositories are')} not listed. Only public ones can
          be reviewed here.
        </p>
      )}
      {suspended.map(({ account, manageUrl }) => (
        <p key={account}>
          The GitHub App is suspended for {account} on GitHub. <GitHubLink href={manageUrl}>Manage</GitHubLink>
        </p>
      ))}
      {truncated && <p>Not all of your repositories are listed.</p>}
      {automaticReviews && active.length > 0 && <p>{AUTOMATIC_REVIEWS_NOTE}</p>}
      {active.map(({ account, manageUrl }) => (
        <p key={account}>
          <GitHubLink href={manageUrl}>
            {active.length === 1 ? 'Change repositories on GitHub' : `Change repositories of ${account}`}
          </GitHubLink>
        </p>
      ))}
    </div>
  );
}

/** Nothing is connected yet: how to change that. */
export function InstallApp({ body: { installUrl, automaticReviews } }: { body: RepositoriesBody }) {
  return (
    <div className={cn(EDGES, 'pb-5')}>
      {/* Before the button: it is about the pull requests of other people too. */}
      {automaticReviews && <p className="mt-3.5 text-sm text-muted-foreground">{AUTOMATIC_REVIEWS_NOTE}</p>}
      {installUrl === null ? (
        <p className="mt-3.5 text-base">Ask the owner of this site how to install the GitHub App.</p>
      ) : (
        <Button asChild size="field" className="mt-3.5 max-md:w-full">
          <a href={installUrl}>Install the GitHub App</a>
        </Button>
      )}
    </div>
  );
}

/** The place of the repositories while they load. Put it in `Loading`. */
export function RepositoryChoiceSkeleton() {
  return (
    <div className="pt-[18px] max-lg:pt-4 max-lg:pb-4">
      <Skeleton className="mx-5 mt-0.5 mb-2.5 h-3.5 w-32 max-lg:hidden" />
      <ChoiceRowsSkeleton />
      <Skeleton className="mx-5 mt-3.5 h-3.5 w-56 max-md:mx-4 lg:hidden" />
    </div>
  );
}

export function StartByAddress() {
  return (
    <p>
      You can always review a public pull request by its address.{' '}
      <Button asChild variant="link">
        <Link href="/">Start a review</Link>
      </Button>
    </p>
  );
}
