'use client';

import { useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import { toast } from 'sonner';

import CodeBlock from '@/components/review/CodeBlock';
import SeverityLabel from '@/components/review/SeverityLabel';
import SeverityMark from '@/components/review/SeverityMark';
import { findingMarkdown } from '@/components/source/finding-markdown';
import HighlightedCode from '@/components/source/HighlightedCode';
import type { CodeLanguage } from '@/components/source/highlight';
import { CODE_INSET } from '@/components/source/layout-classes';
import SandboxProof from '@/components/source/SandboxProof';
import { useHydrated } from '@/components/source/use-hydrated';
import { Button } from '@/components/ui/button';
import { useCopy } from '@/hooks/use-copy';
import { categoryLabel, SEVERITY_LABELS } from '@/lib/categories';
import { capitalise } from '@/lib/format';
import type { FindingView } from '@/lib/review-model';
import { cn } from '@/lib/utils';

export interface FindingNoteProps {
  view: FindingView;
  /** Where it is: "Lines 23–28", or a link to them. */
  location: ReactNode;
  language: CodeLanguage | null;
  /** `inline`: on the frame colour between lines of code. `plain`: a note of the report without code. */
  variant?: 'inline' | 'plain';
  /** `inline` only: the note's own mark, for a finding without lines. */
  showMark?: boolean;
  /** `plain` only: the note the list has selected. */
  current?: boolean;
  className?: string;
}

/** A finding in full: the claim, the suggested fix, the proof and what the verifier said. All of it is untrusted text. */
export default function FindingNote({
  view,
  location,
  language,
  variant = 'inline',
  showMark = false,
  current = false,
  className,
}: FindingNoteProps) {
  const { id, severity, category, issue, suggestion, fixedCode } = view.finding;
  // Only a note that opens in front of the reader fades in, not one the page came with.
  const hydrated = useHydrated();
  const [fades] = useState(hydrated);
  const plain = variant === 'plain';
  const hasFix = suggestion.trim() !== '' || Boolean(fixedCode);

  return (
    <section
      id={id}
      aria-label={`${SEVERITY_LABELS[severity] ?? severity} finding ${id}`}
      data-finding-id={id}
      data-severity={severity}
      data-current={current || undefined}
      className={cn(
        'relative scroll-mt-24 text-base text-foreground [overflow-wrap:anywhere]',
        plain
          ? 'min-w-0 pt-3 pr-6 pb-5 pl-[calc(var(--gutter-sign)+2px)] @max-[600px]/pane:pt-2.5 @max-[600px]/pane:pr-4 @max-[600px]/pane:pb-4 @max-[600px]/pane:pl-2'
          : ['border-y border-border bg-background pt-3.5 pb-[18px] @max-[600px]/pane:pt-2.5 @max-[600px]/pane:pb-4', CODE_INSET],
        fades && !plain && 'animate-disclose',
        className,
      )}
    >
      {showMark && (
        <SeverityMark
          severity={severity}
          className="absolute top-[22px] left-[calc((var(--gutter-mark)-12px)/2)] @max-[600px]/pane:hidden"
        />
      )}
      <div className="flex min-h-7 items-center gap-3.5 text-sm text-muted-foreground @max-[600px]/pane:gap-2.5">
        {/* Enter on the finding's row in the list moves the focus here. */}
        <h4
          data-finding-heading
          tabIndex={-1}
          className="flex min-w-0 flex-wrap items-center gap-x-3.5 rounded-sm @max-[600px]/pane:gap-x-2.5"
        >
          <SeverityLabel severity={severity} /> <span>{categoryLabel(category)}</span> {location}
        </h4>
        <span className="ml-auto shrink-0" aria-hidden>
          {id}
        </span>
        <CopyFinding view={view} />
      </div>
      <p className="mt-1 max-w-[74ch] text-md font-medium whitespace-pre-line">{issue}</p>

      <div className="mt-4">
        {hasFix && (
          <NoteRow title="Suggested fix">
            {suggestion.trim() !== '' && <p className="max-w-[74ch] whitespace-pre-line">{suggestion}</p>}
            {fixedCode && (
              <CodeBlock
                code={fixedCode}
                label="Suggested code, not applied"
                className={cn('not-first:mt-2.5', plain && !current && 'bg-background')}
              >
                <HighlightedCode code={fixedCode} language={language} />
              </CodeBlock>
            )}
          </NoteRow>
        )}
        {view.proof !== null && (
          <NoteRow title="Proof">
            <SandboxProof
              findingId={id}
              repro={view.proof.repro}
              fix={view.proof.fix}
              fixPending={view.proof.fixPending}
              onPlainSurface={plain && !current}
            />
          </NoteRow>
        )}
        <Verifier view={view} />
      </div>
    </section>
  );
}

function NoteRow({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[112px_minmax(0,1fr)] border-t border-border py-3 last:pb-0 @max-[600px]/pane:grid-cols-[minmax(0,1fr)] @max-[600px]/pane:gap-y-1">
      <h5 className="text-sm leading-(--lh-base) font-semibold">{title}</h5>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** What the verifier said and who reported the finding. Runs without a verification step have no such row. */
function Verifier({ view }: { view: FindingView }) {
  const { verification, mergedInto, reason, agentLabel } = view;
  if (verification === 'none') return null;
  return (
    <NoteRow title="Verifier">
      <p
        data-verdict={VERDICT_HOOKS[verification]}
        className="max-w-[74ch] pt-0.5 text-sm whitespace-pre-line text-muted-foreground"
      >
        {verification === 'merged' && mergedInto !== null ? (
          <>
            Merged into{' '}
            <a
              href={`#${mergedInto}`}
              data-select={mergedInto}
              className="text-foreground underline decoration-border-strong underline-offset-3 hover:decoration-current"
            >
              {mergedInto}
            </a>
            .
          </>
        ) : (
          VERDICTS[verification]
        )}
        {reason !== null
          ? ` ${sentence(reason)}`
          : verification === 'not_verified' && ' The run ended before the verifier reached it.'}
        {agentLabel !== null && ` Reported by the ${agentLabel.toLowerCase()} specialist.`}
      </p>
    </NoteRow>
  );
}

const VERDICTS = {
  verified: 'Kept.',
  not_verified: 'Not verified.',
  merged: 'Merged as a duplicate.',
  dropped: 'Dropped.',
  unchecked: 'Not checked yet.',
} as const;

/** `data-verdict` values, the same as on the list's rows. */
const VERDICT_HOOKS = {
  verified: 'verified',
  not_verified: 'unverified',
  merged: 'merged',
  dropped: 'dropped',
  unchecked: undefined,
} as const;

/** A model's reason as a sentence between two others. Only a plain word gets a capital: `src/a.js` and `jwt` stay as they are. */
function sentence(text: string): string {
  const trimmed = text.trim();
  const ended = /[.!?…)]$/.test(trimmed) ? trimmed : `${trimmed}.`;
  return /^[a-z]+[\s,]/.test(ended) ? capitalise(ended) : ended;
}

function CopyFinding({ view }: { view: FindingView }) {
  const { copied, copy } = useCopy();
  const copyFinding = async () => {
    if (await copy(findingMarkdown(view.finding))) toast.success('Finding copied');
    else toast.error('Your browser blocked copying. Select the text and copy it by hand.');
  };
  return (
    <Button
      type="button"
      variant="icon"
      size="sm"
      aria-label="Copy finding"
      title="Copy finding"
      className="-ml-2 [&_svg]:size-3.5 max-md:-my-2 max-md:-mr-3.5 max-md:size-11"
      onClick={() => void copyFinding()}
    >
      {copied ? <Check aria-hidden className="text-pass" /> : <Copy aria-hidden />}
    </Button>
  );
}
