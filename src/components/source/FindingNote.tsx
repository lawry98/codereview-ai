'use client';

import type { ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';

import CodeBlock from '@/components/review/CodeBlock';
import SeverityLabel from '@/components/review/SeverityLabel';
import SeverityMark from '@/components/review/SeverityMark';
import { findingMarkdown } from '@/components/source/finding-markdown';
import HighlightedCode from '@/components/source/HighlightedCode';
import type { CodeLanguage } from '@/components/source/highlight';
import { CODE_INSET } from '@/components/source/layout-classes';
import SandboxProof from '@/components/source/SandboxProof';
import { Button } from '@/components/ui/button';
import { CopiedStatus } from '@/components/ui/copied';
import type { WorkspaceAccount } from '@/components/workspace/workspace-account';
import { useCopy } from '@/hooks/use-copy';
import { categoryLabel, SEVERITY_LABELS } from '@/lib/categories';
import { asSentence, reportedBy } from '@/lib/format';
import { notify } from '@/lib/notify';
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
  /** The level of the note's heading, one below the heading over it. Its parts are one deeper. Default 4. */
  level?: 3 | 4;
  /** Whether long lines of the suggested code and the proof go on below. Default true. */
  wrap?: boolean;
  /** It was just opened where it stands. */
  fades?: boolean;
  /** What the owner of the review can do with it. */
  account?: WorkspaceAccount | null;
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
  level = 4,
  wrap = true,
  fades = false,
  account = null,
  className,
}: FindingNoteProps) {
  const { id, severity, category, title, issue, suggestion, fixedCode } = view.finding;
  const plain = variant === 'plain';
  const hasFix = suggestion.trim() !== '' || Boolean(fixedCode);
  const Heading = level === 3 ? 'h3' : 'h4';
  const actions = account?.renderActions(id) ?? null;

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
          ? 'min-w-0 pt-3 pr-(--pane-end) pb-5 pl-[calc(var(--gutter-sign)+2px)] @max-[600px]/pane:pt-2.5 @max-[600px]/pane:pb-4 @max-[600px]/pane:pl-2'
          : ['border-y border-border bg-background pt-3.5 pb-[18px] @max-[600px]/pane:pt-2.5 @max-[600px]/pane:pb-4', CODE_INSET],
        fades && 'animate-disclose',
        className,
      )}
    >
      {showMark && (
        <SeverityMark
          severity={severity}
          className="absolute top-[22px] left-[calc((var(--gutter-mark)-12px)/2)] @max-[600px]/pane:hidden"
        />
      )}
      <div className="flex min-h-7 max-w-[60rem] items-center gap-3.5 text-sm text-muted-foreground @max-[600px]/pane:gap-2.5">
        {/* Enter on the finding's row in the list moves the focus here. */}
        <Heading
          data-finding-heading
          tabIndex={-1}
          className="flex min-w-0 flex-wrap items-center gap-x-3.5 rounded-sm @max-[600px]/pane:gap-x-2.5"
        >
          <SeverityLabel severity={severity} /> <span>{categoryLabel(category)}</span> {location}
        </Heading>
        <span className="ml-auto shrink-0" aria-hidden>
          {id}
        </span>
        <CopyFinding view={view} />
      </div>
      {title !== undefined && <p className="mt-1 max-w-[74ch] text-md font-medium">{title}</p>}
      <p
        className={cn(
          'mt-1 max-w-[74ch] whitespace-pre-line',
          title === undefined ? 'text-md font-medium' : 'text-base text-foreground-soft',
        )}
      >
        {issue}
      </p>

      <div className="mt-4 max-w-[60rem]">
        {hasFix && (
          <NoteRow level={level} title="Suggested fix">
            {suggestion.trim() !== '' && <p className="max-w-[74ch] whitespace-pre-line">{suggestion}</p>}
            {fixedCode && (
              <CodeBlock
                code={fixedCode}
                label="Suggested code, not applied"
                wrap={wrap}
                className={cn('not-first:mt-2.5', plain && !current && 'bg-background')}
              >
                <HighlightedCode code={fixedCode} language={language} />
              </CodeBlock>
            )}
          </NoteRow>
        )}
        {view.proof !== null && (
          <NoteRow level={level} title="Proof">
            <SandboxProof
              findingId={id}
              repro={view.proof.repro}
              fix={view.proof.fix}
              fixPending={view.proof.fixPending}
              onPlainSurface={plain && !current}
              wrap={wrap}
            />
          </NoteRow>
        )}
        <Verifier view={view} level={level} />
        {actions !== null && (
          <NoteRow level={level} title="Your notes">
            {actions}
          </NoteRow>
        )}
      </div>
    </section>
  );
}

function NoteRow({ level, title, children }: { level: 3 | 4; title: string; children: ReactNode }) {
  const Heading = level === 3 ? 'h4' : 'h5';
  return (
    <div className="relative grid grid-cols-[112px_minmax(0,1fr)] border-t border-border py-3 last:pb-0 @max-[600px]/pane:grid-cols-[minmax(0,1fr)] @max-[600px]/pane:gap-y-1">
      <Heading className="text-sm leading-(--lh-base) font-semibold">{title}</Heading>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** What the verifier said and who reported the finding. Runs without a verification step have no such row. */
function Verifier({ view, level }: { view: FindingView; level: 3 | 4 }) {
  const { verification, mergedInto, reason, agentLabel } = view;
  if (verification === 'none') return null;
  return (
    <NoteRow level={level} title="Verifier">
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
          ? ` ${asSentence(reason)}`
          : verification === 'not_verified' && ' The run ended before the verifier reached it.'}
        {agentLabel !== null && ` ${reportedBy(agentLabel)}`}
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

function CopyFinding({ view }: { view: FindingView }) {
  const { copied, copy } = useCopy();
  const copyFinding = async () => {
    if (!(await copy(findingMarkdown(view.finding)))) {
      void notify('error', 'Your browser blocked copying. Select the text and copy it by hand.');
    }
  };
  return (
    <>
      <Button
        type="button"
        variant="icon"
        size="sm"
        aria-label="Copy finding"
        title="Copy finding"
        // The icon, not the button around it, ends where the code below it does. In pixels like the edge of the pane, or
        // larger text would push the button past it.
        className="-mr-1.5 -ml-2 max-md:-my-2 max-md:-mr-[14px] max-md:size-[44px]"
        onClick={() => void copyFinding()}
      >
        {copied ? <Check aria-hidden className="text-pass" /> : <Copy aria-hidden />}
      </Button>
      <CopiedStatus copied={copied}>Finding copied</CopiedStatus>
    </>
  );
}
