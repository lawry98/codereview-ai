import { type ReactNode, useId } from 'react';
import { ExternalLink } from 'lucide-react';

import { DOCUMENT_EDGES } from '@/components/account/edges';
import { ANCHOR_CLASSES } from '@/components/evals/parts';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/** The sections of the settings, in order, each with where its settings hold. */
export const SECTIONS = {
  reviews: { title: 'Reviews', where: 'Your account', note: 'Saved to your account.' },
  browser: { title: 'Appearance and keyboard', where: 'This browser', note: 'Saved in this browser.' },
  github: { title: 'GitHub', where: 'Your account', note: null },
  data: { title: 'Stored data', where: 'Your account', note: null },
} as const;
export type SectionId = keyof typeof SECTIONS;

/** Its last row has 12px of its own below the text, so the end is as far from the line as in every other document. */
export function SettingsSection({ id, children }: { id: SectionId; children: ReactNode }) {
  const headingId = useId();
  const { title, note } = SECTIONS[id];
  return (
    <section
      id={id}
      aria-labelledby={headingId}
      className={cn(ANCHOR_CLASSES, DOCUMENT_EDGES, 'border-b border-border pt-6 pb-7 last:border-b-0')}
    >
      <div className="max-w-[60rem]">
        <h2 id={headingId} className="text-lg font-semibold tracking-[-0.005em]">
          {title}
        </h2>
        {note !== null && <p className="mt-0.5 text-sm text-muted-foreground">{note}</p>}
        <div className="mt-3">{children}</div>
      </div>
    </section>
  );
}

/** In the sheet, beside the document. In one column the sections follow at once. */
export function Contents() {
  return (
    <nav aria-label="Contents" className="mt-5 border-t border-border max-lg:hidden">
      <ul>
        {Object.entries(SECTIONS).map(([id, { title, where }]) => (
          <li key={id} className="border-b border-border py-1.5">
            <a
              href={`#${id}`}
              className="flex min-h-8 items-center justify-between gap-1.5 px-5 font-medium outline-offset-[-2px] hover:bg-surface-hover"
            >
              {title} <span className="text-sm font-normal text-muted-foreground">{where}</span>
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** A page of GitHub, in a tab of its own. */
export function GitHubSettingsLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Button asChild variant="link" size="sm" className="text-left whitespace-normal">
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
        <ExternalLink aria-hidden />
      </a>
    </Button>
  );
}
