'use client';

import type { ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';

import type { ReviewTarget } from '@/core/source/types';
import { visiblePath } from '@/components/source/FileHeader';
import { usePathHash } from '@/components/source/use-path-hash';
import { linesHref, usesPathHash, type FileRevision } from '@/lib/source-links';
import { cn } from '@/lib/utils';

/** A file of the review as a link needs it. */
export interface LinkedFile extends FileRevision {
  target: ReviewTarget;
  path: string;
}

/** Opens in a new tab: a finished run lives in this page's memory. `hint`: what else screen readers need to know. */
export function GitHubLink({
  href,
  hint,
  className,
  children,
}: {
  href: string;
  hint?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(
        // Above the file header's own button, which fills the whole bar, and high enough that a click does not slip onto it.
        'touch-target relative z-1 inline-flex min-h-6 items-center gap-1 rounded-sm whitespace-nowrap text-foreground underline decoration-border-strong underline-offset-3 hover:decoration-current',
        className,
      )}
    >
      {/* The space keeps the words apart in the accessible name; a flex row does not show it. */}
      {children} {hint !== undefined && <span className="sr-only select-none">{hint}</span>}
      <ExternalLink aria-hidden className="size-3.5 shrink-0" />
    </a>
  );
}

function useLinesHref({ target, path, ...revision }: LinkedFile, line: number | null, endLine: number | null): string | null {
  const pathHash = usePathHash(usesPathHash(target, revision) ? path : null);
  return linesHref(target, path, line, endLine, { ...revision, pathHash });
}

/** "Open file", or nothing for a path that cannot be a link. */
export function FileLink({ file, className }: { file: LinkedFile; className?: string }) {
  const href = useLinesHref(file, null, null);
  return href !== null && (
    <GitHubLink href={href} hint={`${visiblePath(file.path)} on GitHub`} className={className}>
      Open file
    </GitHubLink>
  );
}

/** Where a finding is, as a link to those lines when there is one. */
export function LinesLink({
  file,
  line,
  endLine,
  label,
  remark = '',
}: {
  file: LinkedFile;
  line: number | null;
  endLine: number | null;
  /** "Lines 23–28" */
  label: string;
  /** ", not in the diff": what the page here has to say about the place, after its label. */
  remark?: string;
}) {
  const href = useLinesHref(file, line, endLine);
  const text = `${label}${remark}`;
  return href === null ? (
    <span>{text}</span>
  ) : (
    <GitHubLink href={href} hint={remark === '' ? 'on GitHub' : '(opens on GitHub)'}>
      {text}
    </GitHubLink>
  );
}
