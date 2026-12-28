'use client';

import { useMemo, type ReactNode } from 'react';
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  Circle,
  FileSearch,
  FlaskConical,
  Flag,
  GitMerge,
  Loader2,
  ShieldCheck,
  Users,
  Wrench,
  XCircle,
} from 'lucide-react';

import { truncateText, type RunEvent, type StepKind } from '@/core/events';
import {
  FINDING_CATEGORIES,
  groupFindingsByCategory,
  type FindingWithId,
} from '@/core/review/schema';
import { sandboxProofStatus } from '@/core/sandbox/types';
import CategoryCard from '@/components/CategoryCard';
import SandboxProof, { SandboxProofBadge } from '@/components/SandboxProof';
import ScoreBadge from '@/components/ScoreBadge';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { CATEGORY_CONFIG } from '@/lib/categories';
import {
  formatDuration,
  formatLocation,
  formatNumber,
  formatUsage,
  pluralise,
  stopReasonNote,
} from '@/lib/format';
import {
  buildTimeline,
  describeToolInput,
  laneFinished,
  laneHasOpenCall,
  specialistLabel,
  verdictLabel,
  type CallView,
  type DoneEvent,
  type ErrorEvent,
  type LaneView,
  type ProofView,
  type StepItem,
  type StepView,
  type VerdictEvent,
  type VerdictLabel,
  type VerdictTone,
} from '@/lib/run-timeline';
import { cn, getSeverityColor } from '@/lib/utils';

/**
 * Renders any run's `RunEvent[]` as a timeline: steps, tool calls with their result summaries, findings, verifier
 * verdicts, sandbox results and the final summary or error. Presentational only: the live run (SSE), recorded replays
 * and share links all pass their events here. Events are untrusted data (they quote repository code and model
 * output), so everything is rendered as plain text and unexpected shapes degrade to a generic row instead of throwing.
 *
 * Multi-agent runs (P4): steps whose `step_started` names an `agent` are grouped into one lane per specialist under
 * "Specialist reviewers"; findings attach to their `report_finding` call by `finding.callId` (older recordings without
 * it use the last open report call); verdicts read "Merged into fN", "Verified" or "Dropped by verifier"; the final
 * cards name the reporting specialist and the verdict, and dropped findings are listed apart. Each sandbox proof (a
 * finding's `sandbox_result` repro and fix events in one step) renders as one `SandboxProof` card, and a final card
 * shows its finding's proof status badge (from `sandboxProofStatus`). A run without agents, verdicts, sandbox results
 * or `done.mode` renders exactly as before.
 */

export type RunTimelineStatus = 'idle' | 'running' | 'done' | 'error';

export interface RunTimelineProps {
  events: readonly RunEvent[];
  status: RunTimelineStatus;
  /** What is being reviewed, e.g. `owner/repo#12`. */
  label?: string;
}

const SHORT_INPUT_CHARS = 80;
const FULL_INPUT_CHARS = 500;

export default function RunTimeline({ events, status, label }: RunTimelineProps) {
  const view = useMemo(() => buildTimeline(events), [events]);

  if (status === 'idle' && events.length === 0) return null;

  const running = status === 'running';
  const lastStepIndex = view.steps.length - 1;
  const interrupted = !running && events.length > 0 && view.done === null && view.error === null;
  // Specialists run in parallel, so while the latest step is an agent step every unfinished lane is working.
  const specialistsRunning = running && view.steps.at(-1)?.agent !== undefined;
  const dropped = view.findings.filter((finding) => view.verdicts.get(finding.id)?.decision === 'dropped');

  return (
    <section aria-label="Review run" className="space-y-6 animate-in fade-in duration-500">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold">Agent run</h2>
          {label && <p className="break-all font-mono text-sm text-muted-foreground">{label}</p>}
        </div>
        <StatusBadge status={status} />
      </div>

      <Card className="bg-card border-border py-0">
        <CardContent className="p-4 sm:p-6">
          <ol aria-live="polite" aria-label="Run steps" className="space-y-4">
            {view.steps.length === 0 && running && (
              <li>
                <Spinner label="Starting…" />
              </li>
            )}
            {view.entries.map((entry) =>
              entry.type === 'step' ? (
                <StepRow
                  key={entry.step.stepId}
                  step={entry.step}
                  running={running}
                  active={running && entry.index === lastStepIndex && !view.hasOpenCall}
                  verdicts={view.verdicts}
                />
              ) : (
                <SpecialistLanes
                  key="specialist-lanes"
                  lanes={entry.lanes}
                  running={running}
                  specialistsRunning={specialistsRunning}
                  verdicts={view.verdicts}
                />
              ),
            )}
            {view.done && <DoneRow done={view.done} />}
            {view.error && (
              <li className="flex items-center gap-2 text-sm font-medium text-red-500">
                <XCircle aria-hidden className="h-4 w-4 shrink-0" />
                <span>Run failed</span>
              </li>
            )}
          </ol>
        </CardContent>
      </Card>

      {view.error && <ErrorAlert error={view.error} />}

      {interrupted &&
        (status === 'error' ? (
          <Alert variant="destructive">
            <AlertCircle aria-hidden />
            <AlertTitle>Run interrupted</AlertTitle>
            <AlertDescription>The run stopped before it finished, so there is no final result.</AlertDescription>
          </Alert>
        ) : (
          <p className="text-sm text-muted-foreground">The run ended before it finished, so there is no final result.</p>
        ))}

      {view.done && (
        <DoneSummary
          done={view.done}
          findings={view.findings.filter(
            (finding) =>
              view.verdicts.get(finding.id)?.decision !== 'dropped' &&
              (FINDING_CATEGORIES as readonly string[]).includes(finding.category),
          )}
          dropped={dropped}
          counts={verificationCounts(view.findings.length, dropped, view.verdicts)}
          verdicts={view.verdicts}
          findingAgents={view.findingAgents}
          proofs={view.proofs}
        />
      )}
    </section>
  );
}

function StatusBadge({ status }: { status: RunTimelineStatus }) {
  switch (status) {
    case 'running':
      return (
        <Badge variant="outline" className="gap-1.5">
          <Loader2 aria-hidden className="animate-spin" />
          Running
        </Badge>
      );
    case 'done':
      return (
        <Badge variant="outline" className="bg-green-500/10 text-green-500 border-green-500/20">
          Finished
        </Badge>
      );
    case 'error':
      return (
        <Badge variant="outline" className="bg-red-500/10 text-red-500 border-red-500/20">
          Failed
        </Badge>
      );
    default:
      return null;
  }
}

function Spinner({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <Loader2 aria-hidden className="h-3.5 w-3.5 shrink-0 animate-spin" />
      {label}
    </span>
  );
}

const STEP_ICONS: Record<StepKind, typeof Bot> = {
  review: Bot,
  tool: FileSearch,
  verify: ShieldCheck,
  sandbox: FlaskConical,
  other: Circle,
};

function StepRow({
  step,
  running,
  active,
  verdicts,
}: {
  step: StepView;
  running: boolean;
  active: boolean;
  verdicts: Map<string, VerdictEvent>;
}) {
  const Icon = STEP_ICONS[step.kind] ?? Circle;
  return (
    <li className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Icon aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground" />
        <span className="break-words text-sm font-medium">{step.label}</span>
        {active && <Spinner label="Working…" />}
      </div>
      {step.items.length > 0 && (
        <ol className="ml-2 space-y-3 border-l border-border pl-4">
          {step.items.map((item, index) => (
            <li key={index} className="text-sm">
              <StepItemRow item={item} running={running} verdicts={verdicts} />
            </li>
          ))}
        </ol>
      )}
    </li>
  );
}

/** (P4) The specialist reviewers of a multi-agent run: one lane per agent with its steps and a findings count. */
function SpecialistLanes({
  lanes,
  running,
  specialistsRunning,
  verdicts,
}: {
  lanes: LaneView[];
  running: boolean;
  specialistsRunning: boolean;
  verdicts: Map<string, VerdictEvent>;
}) {
  return (
    <li className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Users aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground" />
        <h3 className="text-sm font-medium">Specialist reviewers</h3>
        <span className="text-xs text-muted-foreground">{pluralise(lanes.length, 'specialist')} in parallel</span>
      </div>
      <ul aria-label="Specialist reviewers" className="ml-2 space-y-4 border-l border-border pl-4">
        {lanes.map((lane) => {
          const lastStep = lane.steps.length - 1;
          const working = specialistsRunning && !laneHasOpenCall(lane) && !laneFinished(lane);
          return (
            <li key={lane.agent} data-agent={lane.agent} className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <h4 className="text-sm font-semibold">{lane.label}</h4>
                <Badge variant="outline" className="text-muted-foreground">
                  {pluralise(lane.findingCount, 'finding')}
                </Badge>
              </div>
              <ol aria-label={`${lane.label} steps`} className="space-y-4">
                {lane.steps.map((step, index) => (
                  <StepRow
                    key={step.stepId}
                    step={step}
                    running={running}
                    active={working && index === lastStep}
                    verdicts={verdicts}
                  />
                ))}
              </ol>
            </li>
          );
        })}
      </ul>
    </li>
  );
}

function StepItemRow({
  item,
  running,
  verdicts,
}: {
  item: StepItem;
  running: boolean;
  verdicts: Map<string, VerdictEvent>;
}): ReactNode {
  switch (item.type) {
    case 'call':
      return <CallRow call={item} running={running} verdicts={verdicts} />;
    case 'finding':
      return <FindingInline finding={item.finding} verdict={verdicts.get(item.finding.id)} />;
    case 'verdict':
      return <VerdictRow event={item.event} />;
    case 'proof':
      return <SandboxProof findingId={item.proof.findingId} repro={item.proof.repro} fix={item.proof.fix} />;
  }
}

function CallRow({
  call,
  running,
  verdicts,
}: {
  call: CallView;
  running: boolean;
  verdicts: Map<string, VerdictEvent>;
}) {
  const fullInput = call.input === undefined ? '' : describeToolInput(call.name, call.input);
  const shortInput = truncateText(fullInput, SHORT_INPUT_CHARS);
  const { result } = call;

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Wrench aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <code className="font-mono text-xs font-semibold">{call.name}</code>
        {shortInput && (
          <span
            className="min-w-0 break-all font-mono text-xs text-muted-foreground"
            title={fullInput.length > SHORT_INPUT_CHARS ? truncateText(fullInput, FULL_INPUT_CHARS) : undefined}
          >
            {shortInput}
          </span>
        )}
      </div>
      {result ? (
        <p
          data-ok={String(result.ok)}
          className={cn('flex items-start gap-1.5 text-xs', result.ok ? 'text-muted-foreground' : 'text-red-500')}
        >
          {result.ok ? (
            <CheckCircle2 aria-hidden className="mt-px h-3.5 w-3.5 shrink-0 text-green-500" />
          ) : (
            <XCircle aria-hidden className="mt-px h-3.5 w-3.5 shrink-0" />
          )}
          <span className="sr-only">{result.ok ? 'Succeeded:' : 'Failed:'}</span>
          <span className="min-w-0 break-words">{result.summary || (result.ok ? 'Done' : 'Failed')}</span>
        </p>
      ) : running ? (
        <Spinner label="Running…" />
      ) : (
        <p className="text-xs text-muted-foreground">No result (the run ended first).</p>
      )}
      {call.findings.map((finding) => (
        <FindingInline key={finding.id} finding={finding} verdict={verdicts.get(finding.id)} />
      ))}
    </div>
  );
}

function FindingInline({ finding, verdict }: { finding: FindingWithId; verdict?: VerdictEvent }) {
  const dropped = verdict?.decision === 'dropped';
  const location = finding.file !== null ? formatLocation(finding.file, finding.line, finding.endLine) : null;
  const category = CATEGORY_CONFIG[finding.category]?.label ?? String(finding.category);
  return (
    <div
      data-finding-id={finding.id}
      className={cn('space-y-1 rounded-md border border-border bg-muted/30 p-2', dropped && 'opacity-60')}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant="outline" className={getSeverityColor(finding.severity)}>
          {finding.severity}
        </Badge>
        <Badge variant="outline">{category}</Badge>
        {location && <code className="min-w-0 break-all font-mono text-xs">{location}</code>}
        {dropped && (
          <Badge variant="outline" className="text-muted-foreground">
            {verdict.stage === 'merge' ? 'merged' : 'dropped'}
          </Badge>
        )}
      </div>
      <p className={cn('break-words text-sm', dropped && 'line-through')}>{finding.issue}</p>
    </div>
  );
}

function VerdictRow({ event }: { event: VerdictEvent }) {
  const label = verdictLabel(event);
  const Icon = event.stage === 'merge' ? GitMerge : ShieldCheck;
  return (
    <div className="space-y-1" data-verdict-for={event.findingId}>
      <div className="flex flex-wrap items-center gap-2">
        <Icon aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <span className="text-xs">
          Finding <code className="font-mono">{event.findingId}</code>
        </span>
        <VerdictBadge label={label} />
      </div>
      {event.reason && <p className="break-words text-xs text-muted-foreground">{event.reason}</p>}
    </div>
  );
}

const VERDICT_TONE_CLASSES: Record<VerdictTone, string> = {
  verified: 'bg-green-500/10 text-green-500 border-green-500/20',
  unverified: 'bg-amber-500/10 text-amber-500 border-amber-500/20',
  merged: 'bg-blue-500/10 text-blue-500 border-blue-500/20',
  dropped: 'bg-red-500/10 text-red-500 border-red-500/20',
};

function VerdictBadge({ label, title }: { label: VerdictLabel; title?: string }) {
  return (
    <Badge variant="outline" data-verdict={label.tone} className={VERDICT_TONE_CLASSES[label.tone]} title={title}>
      {label.text}
    </Badge>
  );
}

function DoneRow({ done }: { done: DoneEvent }) {
  const stopped = done.stopReason !== undefined && done.stopReason !== 'finished';
  return (
    <li className="flex flex-wrap items-center gap-2 text-sm font-medium">
      <Flag aria-hidden className={cn('h-4 w-4 shrink-0', stopped ? 'text-amber-500' : 'text-green-500')} />
      <span>
        {stopped ? 'Stopped early' : 'Review finished'}: score {done.overallScore}/10,{' '}
        {pluralise(done.findingCount, 'finding')}
      </span>
    </li>
  );
}

const MULTI_AGENT_TITLE =
  'Specialist reviewers ran in parallel; duplicate findings were merged and a verifier re-checked the rest.';

/** (P4) What happened to the reported findings of a run; `reported = merged + dropped + kept`. */
interface VerificationCounts {
  reported: number;
  /** Dropped at the merge step as duplicates of another finding. */
  merged: number;
  /** Dropped by the verifier. */
  dropped: number;
  kept: number;
}

function verificationCounts(
  reported: number,
  dropped: readonly FindingWithId[],
  verdicts: Map<string, VerdictEvent>,
): VerificationCounts {
  const merged = dropped.filter((finding) => verdicts.get(finding.id)?.stage === 'merge').length;
  return { reported, merged, dropped: dropped.length - merged, kept: reported - dropped.length };
}

function DoneSummary({
  done,
  findings,
  dropped,
  counts,
  verdicts,
  findingAgents,
  proofs,
}: {
  done: DoneEvent;
  /** Kept findings with a known category: the final cards. */
  findings: FindingWithId[];
  /** Findings with a `dropped` verdict (merge or verifier), in first-seen order. */
  dropped: FindingWithId[];
  counts: VerificationCounts;
  verdicts: Map<string, VerdictEvent>;
  findingAgents: Map<string, string>;
  /** Each finding's latest sandbox proof attempt. */
  proofs: Map<string, ProofView>;
}) {
  const stopNote = stopReasonNote(done.stopReason);
  const groups = groupFindingsByCategory(findings);
  const categories = FINDING_CATEGORIES.filter((category) => groups[category].length > 0);

  return (
    <div className="space-y-4">
      {/* Simulated (Mock provider) results are always labelled as such (same wording as AnalysisResults). */}
      <div className="flex flex-wrap items-center justify-end gap-2 text-xs text-muted-foreground">
        {done.simulated && (
          <Badge
            variant="outline"
            className="bg-amber-500/10 text-amber-500 border-amber-500/20"
            title="Produced by the built-in mock reviewer because no AI provider is in use. Illustrative only, not a real AI review."
          >
            Simulated
          </Badge>
        )}
        {done.simulated ? (
          <span>Mock reviewer, no AI provider in use: results are illustrative only.</span>
        ) : (
          <span>
            Reviewed by {done.provider} <span className="font-mono">{done.model}</span>
          </span>
        )}
      </div>

      <div className="flex items-start gap-4 rounded-lg border border-border bg-card p-6">
        <ScoreBadge score={done.overallScore} size="lg" />
        <div className="min-w-0 flex-1 space-y-2">
          <h3 className="text-lg font-semibold">Overall Score</h3>
          <p className="whitespace-pre-line break-words text-muted-foreground">{done.summary}</p>
          <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <Stat term="Findings" value={formatNumber(done.findingCount)} />
            <Stat term="Duration" value={formatDuration(done.durationMs)} />
            <Stat term="Tokens" value={formatUsage(done.usage)} />
            {done.steps !== undefined && <Stat term="Steps" value={formatNumber(done.steps)} />}
          </dl>
          {done.mode === 'multi-agent' && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <Badge
                variant="outline"
                className="bg-blue-500/10 text-blue-500 border-blue-500/20"
                title={MULTI_AGENT_TITLE}
              >
                Multi-agent
              </Badge>
              <dl className="flex flex-wrap gap-x-4 gap-y-1">
                <Stat term="Reported" value={formatNumber(counts.reported)} />
                <Stat term="Merged" value={formatNumber(counts.merged)} />
                <Stat term="Dropped" value={formatNumber(counts.dropped)} />
                <Stat term="Kept" value={formatNumber(counts.kept)} />
              </dl>
            </div>
          )}
          {done.sandbox === 'off' && (
            <p className="text-xs text-muted-foreground">
              Sandbox proofs did not run: no sandbox was available for this run.
            </p>
          )}
          {stopNote && <p className="text-sm text-amber-500">{stopNote}</p>}
        </div>
      </div>

      {categories.length > 0 && (
        <div className="grid gap-4">
          {categories.map((category) => (
            <CategoryCard
              key={category}
              title={CATEGORY_CONFIG[category].title}
              items={groups[category]}
              itemBadges={(item) => (
                <FindingCardBadges
                  agent={findingAgents.get(item.id)}
                  verdict={verdicts.get(item.id)}
                  proof={proofs.get(item.id)}
                />
              )}
            />
          ))}
        </div>
      )}

      {dropped.length > 0 && (
        <details className="rounded-lg border border-border bg-card p-4 text-sm">
          <summary className="cursor-pointer font-medium">
            Dropped findings ({formatNumber(dropped.length)})
          </summary>
          <p className="mt-2 text-xs text-muted-foreground">
            Merged duplicates and findings the verifier dropped. They are left out of the results above.
          </p>
          <ul aria-label="Dropped findings" className="mt-3 space-y-3">
            {dropped.map((finding) => (
              <li key={finding.id}>
                <DroppedFindingRow
                  finding={finding}
                  verdict={verdicts.get(finding.id)}
                  agent={findingAgents.get(finding.id)}
                />
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/**
 * (P4) Extra badges of a final finding card: the reporting specialist, the verdict and the sandbox proof status; none
 * in single-agent runs and in runs without verdicts or proofs.
 */
function FindingCardBadges({ agent, verdict, proof }: { agent?: string; verdict?: VerdictEvent; proof?: ProofView }) {
  if (agent === undefined && verdict === undefined && proof === undefined) return null;
  return (
    <>
      {agent !== undefined && <SpecialistBadge agent={agent} />}
      {verdict !== undefined && <VerdictBadge label={verdictLabel(verdict)} title={verdict.reason || undefined} />}
      {proof !== undefined && (
        <SandboxProofBadge status={sandboxProofStatus(proof.repro, proof.fix)} prefix="Sandbox: " />
      )}
    </>
  );
}

function SpecialistBadge({ agent }: { agent: string }) {
  return (
    <Badge variant="outline" className="text-xs text-muted-foreground" data-specialist={agent}>
      Reported by {specialistLabel(agent)}
    </Badge>
  );
}

function DroppedFindingRow({
  finding,
  verdict,
  agent,
}: {
  finding: FindingWithId;
  verdict?: VerdictEvent;
  agent?: string;
}) {
  const location = finding.file !== null ? formatLocation(finding.file, finding.line, finding.endLine) : null;
  const category = CATEGORY_CONFIG[finding.category]?.label ?? String(finding.category);
  return (
    <div data-dropped-finding-id={finding.id} className="space-y-1 rounded-md border border-border bg-muted/30 p-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <code className="font-mono text-xs text-muted-foreground">{finding.id}</code>
        <Badge variant="outline" className={getSeverityColor(finding.severity)}>
          {finding.severity}
        </Badge>
        <Badge variant="outline">{category}</Badge>
        {location && <code className="min-w-0 break-all font-mono text-xs">{location}</code>}
        {verdict && <VerdictBadge label={verdictLabel(verdict)} />}
        {agent !== undefined && <SpecialistBadge agent={agent} />}
      </div>
      <p className="break-words text-sm">{finding.issue}</p>
      {verdict?.reason && <p className="break-words text-xs text-muted-foreground">{verdict.reason}</p>}
    </div>
  );
}

function Stat({ term, value }: { term: string; value: string }) {
  return (
    <div className="flex gap-1">
      <dt>{term}:</dt>
      <dd className="font-medium text-foreground">{value}</dd>
    </div>
  );
}

function ErrorAlert({ error }: { error: ErrorEvent }) {
  return (
    <Alert variant="destructive">
      <AlertCircle aria-hidden />
      <AlertTitle>Review failed</AlertTitle>
      <AlertDescription>
        <p className="break-words">{error.message || 'Something went wrong.'}</p>
        <p className="font-mono text-xs">
          {error.code}
          {error.retryable ? ' · you can try again' : ''}
        </p>
      </AlertDescription>
    </Alert>
  );
}
