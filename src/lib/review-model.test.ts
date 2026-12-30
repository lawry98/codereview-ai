import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { buildRunReport } from '@/core/agent/report';
import { NOT_VERIFIED_PREFIX } from '@/core/agent/verifier';
import type { RunEvent, RunEventInput } from '@/core/events';
import { FINDING_CATEGORIES, type FindingWithId } from '@/core/review/schema';
import { RunRecordingSchema, type RunRecording } from '@/core/runs/recording';
import {
  buildReviewModel,
  compareFindings,
  filterFindings,
  filterOptions,
  modelFromAnalysis,
  NO_FILE,
  NO_FILTERS,
  runningSnippetModel,
  verificationLabel,
  type FindingFilters,
  type FindingView,
  type ReviewModel,
  type StatusOf,
} from '@/lib/review-model';
import { mockRecordings } from '@/test/mock-recordings';
import {
  call,
  done,
  failure,
  finish,
  makeFinding,
  mergedInto,
  read,
  report,
  result,
  RICH_FINDINGS,
  richRun,
  sandboxRun,
  SINGLE_INPUTS,
  singleRun,
  stampRun,
  step,
  verdict,
} from '@/test/run-fixtures';
import type { AnalyzeResponse } from '@/types';

type Status = 'idle' | 'running' | 'done' | 'error';

const model = (events: readonly RunEvent[], status: Status = 'done', error: string | null = null): ReviewModel =>
  buildReviewModel({ events, status, error });
const of = (inputs: readonly RunEventInput[], status: Status = 'done') => model(stampRun(inputs), status);
const ids = (views: readonly FindingView[]) => views.map((view) => view.finding.id);
const byId = (review: ReviewModel, id: string): FindingView => {
  const view = [...review.kept, ...review.leftOut].find((candidate) => candidate.finding.id === id);
  if (!view) throw new Error(`No finding ${id}`);
  return view;
};

/** What must hold for any input at all. */
function expectConsistent(review: ReviewModel) {
  const { tally } = review;
  expect(tally.kept).toBe(review.kept.length);
  expect(tally.merged + tally.dropped).toBe(review.leftOut.length);
  expect(tally.reported).toBe(tally.merged + tally.dropped + tally.kept);
  const all = ids([...review.kept, ...review.leftOut]);
  expect(new Set(all).size).toBe(all.length);
  expect([...review.kept].sort(compareFindings)).toEqual(review.kept);
  expect(review.live === null).toBe(review.phase !== 'running');
  for (const view of review.kept) expect(['merged', 'dropped']).not.toContain(view.verification);
  for (const view of review.leftOut) expect(['merged', 'dropped']).toContain(view.verification);
}

/* ---- Recorded demo runs ------------------------------------------------------------------------------------------- */

/** The bundled files. A real model may have made them, so nothing is known about what they found. */
const RECORDINGS_DIR = join(process.cwd(), 'demo/recordings');
const RECORDINGS: [string, RunRecording][] = readdirSync(RECORDINGS_DIR)
  .filter((name) => name.endsWith('.json'))
  .sort()
  .map((name) => [name, RunRecordingSchema.parse(JSON.parse(readFileSync(join(RECORDINGS_DIR, name), 'utf8')))]);

/** Runs of the Mock provider on the same examples, made here: what they hold is known. */
const MOCK_RUNS = await mockRecordings();
const RUNS: [string, RunRecording][] = [
  ...RECORDINGS,
  ...[...MOCK_RUNS].map(([slug, recording]): [string, RunRecording] => [`${slug} by the Mock provider`, recording]),
];
const isNotVerified = (reason: string) => reason.startsWith(NOT_VERIFIED_PREFIX);

describe('buildReviewModel on the recorded demo runs', () => {
  it('covers every bundled recording', () => {
    expect(RECORDINGS).toHaveLength(6);
    expect(MOCK_RUNS.size).toBe(6);
    for (const recording of MOCK_RUNS.values()) expect(recording).toMatchObject({ simulated: true, provider: 'mock' });
  });

  it.each(RUNS)('%s: agrees with the run report every other surface uses', (_name, recording) => {
    const review = buildReviewModel({ events: recording.events, status: 'done', error: null });
    const summary = buildRunReport(recording.events, {
      label: recording.label,
      runBy: { provider: recording.provider, model: recording.model, simulated: recording.simulated },
    });

    expectConsistent(review);
    expect(review.phase).toBe('done');
    expect(review.multiAgent).toBe(true);
    expect(ids(review.kept).sort()).toEqual(summary.findings.map((finding) => finding.id).sort());
    expect(review.leftOut).toHaveLength(summary.droppedCount);
    expect(review.score).toBe(summary.overallScore);
    expect(review.summary).toBe(summary.summary);
    expect(review.done?.findingCount).toBe(review.kept.length);
    expect(review.simulated).toBe(recording.simulated);
    expect(review.reviewer).toEqual({ provider: recording.provider, model: recording.model });
    expect(review.failure).toBeNull();
    // Every finding of these runs names its specialist and has a verdict; no recording is made with a sandbox.
    for (const view of [...review.kept, ...review.leftOut]) {
      expect(view.agentId).not.toBeNull();
      expect(view.reason).not.toBeNull();
      expect(view.proof).toBeNull();
    }
    // The Mock's verifier judges every finding; that of a real model may fail to, and its verdict then says so.
    const reasons = new Map(recording.events.flatMap((event) => (event.type === 'verdict' ? [[event.findingId, event.reason]] : [])));
    for (const view of review.kept) {
      const open = !recording.simulated && isNotVerified(reasons.get(view.finding.id)!);
      expect(view.verification).toBe(open ? 'not_verified' : 'verified');
    }
    // Four specialists read the same files: each file is listed once.
    const paths = review.openedFiles.map((file) => file.path);
    expect(new Set(paths).size).toBe(paths.length);
    for (const file of review.openedFiles) {
      expect(file.startLine ?? 1).toBeGreaterThan(0);
      expect(file.endLine ?? Infinity).toBeGreaterThanOrEqual(file.startLine ?? 1);
    }
    // The Mock provider reads whole files; a real model may read a part, or find the diff enough.
    if (recording.simulated) {
      expect(paths.length).toBeGreaterThan(0);
      for (const file of review.openedFiles) {
        expect(file.startLine).toBe(1);
        expect(file.endLine).toBeGreaterThan(0);
      }
    }
  });

  it.each(RUNS)('%s: stays consistent after every single event of a replay', (_name, recording) => {
    const stages: string[] = [];
    const whileRunning = recording.simulated ? ['unchecked', 'verified'] : ['unchecked', 'verified', 'not_verified'];
    for (let end = 0; end <= recording.events.length; end += 1) {
      const events = recording.events.slice(0, end);
      const review = buildReviewModel({ events, status: end === recording.events.length ? 'done' : 'running', error: null });
      expectConsistent(review);
      if (review.live) {
        if (stages.at(-1) !== review.live.stage) stages.push(review.live.stage);
        for (const view of review.kept) expect(whileRunning).toContain(view.verification);
      }
    }
    // Forwards only, whatever the run did.
    expect(stages.slice(0, 2)).toEqual(['starting', 'reviewing']);
    expect(['starting', 'reviewing', 'merging', 'verifying'].filter((stage) => stages.includes(stage))).toEqual(stages);
  });

  it('ts-sql-injection: keeps 3 of 12 findings and says where the other 9 went', () => {
    const recording = MOCK_RUNS.get('ts-sql-injection')!;
    const review = buildReviewModel({ events: recording.events, status: 'done', error: null });

    expect(review.tally).toEqual({ reported: 12, merged: 9, dropped: 0, kept: 3 });
    expect(review.counts).toEqual({ critical: 3, warning: 0, info: 0 });
    // Same severity and file, so by line.
    expect(review.kept.map(({ finding }) => [finding.id, finding.line])).toEqual([
      ['f1', 37],
      ['f5', 55],
      ['f9', 74],
    ]);
    expect(review.leftOut.map((view) => [view.finding.id, view.mergedInto])).toEqual([
      ['f2', 'f1'], ['f3', 'f1'], ['f4', 'f1'],
      ['f6', 'f5'], ['f7', 'f5'], ['f8', 'f5'],
      ['f10', 'f9'], ['f11', 'f9'], ['f12', 'f9'],
    ]);
    expect(byId(review, 'f2')).toMatchObject({ agentId: 'correctness', agentLabel: 'Correctness' });
    expect(review.openedFiles).toEqual([{ path: 'src/routes/products.ts', startLine: 1, endLine: 83 }]);
  });
});

/* ---- Verdicts, proofs, order, counts -------------------------------------------------------------------------------- */

describe('buildReviewModel on a multi-agent run', () => {
  const review = model(richRun());

  it('sorts kept findings by severity, then file, then line, with file-level ones first in their file', () => {
    expectConsistent(review);
    expect(ids(review.kept)).toEqual(['f1', 'f8', 'f4', 'f2', 'f5', 'f7']);
    expect(ids(review.leftOut)).toEqual(['f3', 'f6']); // as reported
    expect(review.counts).toEqual({ critical: 1, warning: 2, info: 3 });
    expect(review.tally).toEqual({ reported: 8, merged: 1, dropped: 1, kept: 6 });
  });

  it('maps every verdict, and strips only the "Not verified: " prefix from a reason', () => {
    expect(byId(review, 'f1')).toMatchObject({
      agentId: 'security',
      agentLabel: 'Security',
      verification: 'verified',
      mergedInto: null,
      reason: 'Lines 23-28 call jwt.decode and nothing later verifies the signature.',
    });
    expect(byId(review, 'f3')).toMatchObject({
      verification: 'merged',
      mergedInto: 'f1',
      reason: 'Duplicate of f1 (same file, overlapping lines, compatible category).',
    });
    expect(byId(review, 'f5')).toMatchObject({
      verification: 'not_verified',
      reason: "the run's time limit was reached.",
    });
    expect(byId(review, 'f6')).toMatchObject({
      verification: 'dropped',
      mergedInto: null,
      reason: 'src/app.js mounts requireApiKey in front of this router.',
    });
    expect(ids([...review.kept, ...review.leftOut]).map((id) => verificationLabel(byId(review, id)))).toEqual([
      'Verified', 'Verified', 'Verified', 'Verified', 'Not verified', 'Verified', 'Merged into f1', 'Dropped by verifier',
    ]);
  });

  it('treats a verdict without a stage as the verifier\u2019s', () => {
    const old = of([
      step('s', 'Step 1', 'review'),
      { type: 'finding', finding: RICH_FINDINGS.f1 },
      { type: 'finding', finding: RICH_FINDINGS.f2 },
      verdict('f1', 'kept', 'Checked.'),
      verdict('f2', 'dropped', 'Intended.'),
      done(),
    ]);
    expect(byId(old, 'f1').verification).toBe('verified');
    expect(byId(old, 'f2').verification).toBe('dropped');
  });

  it('takes a proof\u2019s status from its exit codes', () => {
    const f1 = byId(review, 'f1');
    expect(f1.proof?.status).toBe('proven');
    expect(f1.proof?.repro).toMatchObject({ phase: 'repro', exitCode: 1 });
    expect(f1.proof?.fix).toMatchObject({ phase: 'fix', exitCode: 0 });
    expect(byId(review, 'f4').proof?.status).toBe('fix_failed');
    expect(byId(review, 'f2').proof).toBeNull();

    const proofOf = (...runs: RunEventInput[]) =>
      byId(of([{ type: 'finding', finding: RICH_FINDINGS.f1 }, step('sandbox-f1', 'Sandbox proof for f1', 'sandbox'), ...runs, done()]), 'f1').proof;
    // `passed` claims success, the exit code says otherwise.
    expect(proofOf(sandboxRun('f1', 'repro', 1), sandboxRun('f1', 'fix', null, { passed: true }))?.status).toBe('reproduced');
    expect(proofOf(sandboxRun('f1', 'repro', 0, { passed: false }))?.status).toBe('not_reproduced');
    expect(proofOf(sandboxRun('f1', 'repro', null, { timedOut: true }))?.status).toBe('inconclusive');
    expect(proofOf(sandboxRun('f1', 'fix', 0))).toMatchObject({ status: 'inconclusive', repro: null });
    // A repeated attempt replaces the first one.
    expect(proofOf(sandboxRun('f1', 'repro', 1), sandboxRun('f1', 'fix', 0), sandboxRun('f1', 'repro', 0))).toMatchObject({
      status: 'not_reproduced',
      fix: null,
    });
  });

  it('marks a proof as waiting for its fix run only while that run may still arrive', () => {
    const start = [step('v', 'Verifying 1 finding', 'verify'), { type: 'finding', finding: RICH_FINDINGS.f1 } as const, step('sandbox-f1', 'Sandbox proof for f1', 'sandbox')];
    const pending = (inputs: RunEventInput[], status: Status) => byId(of(inputs, status), 'f1').proof?.fixPending;
    expect(pending([...start, sandboxRun('f1', 'repro', 1)], 'running')).toBe(true);
    expect(pending([...start, sandboxRun('f1', 'repro', 1), sandboxRun('f1', 'fix', 0)], 'running')).toBe(false);
    expect(pending([...start, sandboxRun('f1', 'repro', 0)], 'running')).toBe(false); // nothing to fix
    expect(pending([...start, sandboxRun('f1', 'repro', 1), step('sandbox-f2', 'Sandbox proof for f2', 'sandbox')], 'running')).toBe(false);
    expect(pending([...start, sandboxRun('f1', 'repro', 1)], 'idle')).toBe(false);
  });

  it('says "none" when the run has no verification step', () => {
    const single = model(singleRun());
    expectConsistent(single);
    expect(single.multiAgent).toBe(false);
    expect(ids(single.kept)).toEqual(['f1', 'f4']);
    for (const view of single.kept) {
      expect(view).toMatchObject({ verification: 'none', agentId: null, agentLabel: null, reason: null, proof: null });
      expect(verificationLabel(view)).toBeNull();
    }
  });

  it('says "unchecked" while a verdict may still come, and "not verified" when the run ended without one', () => {
    const running = model(richRun('review'), 'running');
    expect(new Set(running.kept.map((view) => view.verification))).toEqual(new Set(['unchecked']));
    for (const status of ['idle', 'error'] as const) {
      const ended = model(richRun('review'), status);
      expect(new Set(ended.kept.map((view) => view.verification))).toEqual(new Set(['not_verified']));
      expect(ended.kept.every((view) => view.reason === null)).toBe(true);
    }
    // One finding the verifier never mentioned, in a run that finished.
    const partial = of([
      step('security/1', 'Step 1', 'review', 'security'),
      ...report('security/1', 'c1', RICH_FINDINGS.f1),
      ...report('security/1', 'c2', RICH_FINDINGS.f2),
      verdict('f1', 'kept', 'Checked.', 'verify'),
      done({ mode: 'multi-agent' }),
    ]);
    expect(byId(partial, 'f1').verification).toBe('verified');
    expect(byId(partial, 'f2').verification).toBe('not_verified');
  });
});

describe('compareFindings', () => {
  const view = (overrides: Partial<FindingWithId> & Pick<FindingWithId, 'id'>) =>
    modelFromAnalysis({ ...ANALYSIS, findings: [makeFinding(overrides)] }).kept[0];
  const order = (...views: FindingView[]) => {
    const sorted = ids([...views].sort(compareFindings));
    expect(ids([...views].reverse().sort(compareFindings))).toEqual(sorted); // a total order
    return sorted;
  };

  it('puts severity before file before line', () => {
    expect(
      order(
        view({ id: 'f1', severity: 'info', file: 'a.js', line: 1 }),
        view({ id: 'f2', severity: 'critical', file: 'z.js', line: 9 }),
        view({ id: 'f3', severity: 'warning', file: 'b.js', line: 2 }),
        view({ id: 'f4', severity: 'warning', file: 'a.js', line: 50 }),
        view({ id: 'f5', severity: 'warning', file: 'a.js', line: 7 }),
      ),
    ).toEqual(['f2', 'f5', 'f4', 'f3', 'f1']);
  });

  it('puts findings about a whole review, then a whole file, before the ones on a line', () => {
    expect(
      order(
        view({ id: 'f1', file: 'a.js', line: 1 }),
        view({ id: 'f2', file: 'a.js', line: null }),
        view({ id: 'f3', file: null, line: null }),
      ),
    ).toEqual(['f3', 'f2', 'f1']);
  });

  it('settles ties by id in reporting order, and sorts an unknown severity last', () => {
    expect(
      order(view({ id: 'f10' }), view({ id: 'f2' }), view({ id: 'f1', severity: 'blocker' as FindingWithId['severity'] })),
    ).toEqual(['f2', 'f10', 'f1']);
  });
});

/* ---- Phases --------------------------------------------------------------------------------------------------------- */

describe('phases', () => {
  const partial = SINGLE_INPUTS.slice(0, 9); // f4 is reported, f1 is not

  it('done, with the result', () => {
    const review = model(singleRun());
    expect(review).toMatchObject({ phase: 'done', live: null, failure: null, score: 3, simulated: false });
    expect(review.summary).toContain('trusts unsigned tokens');
    expect(review.reviewer).toEqual({ provider: 'anthropic', model: 'claude-opus-5-5' });
    // Recordings from before `stopReason` existed finished normally.
    expect(model(singleRun({ stopReason: undefined })).phase).toBe('done');
  });

  it.each(['step_limit', 'tool_call_limit', 'token_limit', 'time_limit', 'no_tool_call'] as const)(
    'stopped_early for %s, with its findings and score',
    (stopReason) => {
      const review = model(singleRun({ stopReason }));
      expect(review).toMatchObject({ phase: 'stopped_early', live: null, failure: null, score: 3 });
      expect(review.kept).toHaveLength(2);
    },
  );

  it('failed: the run\u2019s own error, with the findings so far', () => {
    const review = of([...partial, failure()], 'error');
    expect(review.phase).toBe('failed');
    expect(review.failure).toEqual({
      message: 'The AI provider did not answer in time. Try the review again in a minute.',
      code: 'provider_error',
      retryable: true,
    });
    expect(ids(review.kept)).toEqual(['f4']);
    expect(review).toMatchObject({ live: null, done: null, summary: null, score: null, reviewer: null });
    expect(of([failure({ message: '' })], 'error').failure?.message).toBe('Something went wrong.');
  });

  it('interrupted: no terminal event and a hook error', () => {
    const review = model(stampRun(partial), 'error', 'The connection to the server was lost.');
    expect(review).toMatchObject({
      phase: 'interrupted',
      live: null,
      failure: { message: 'The connection to the server was lost.', code: null, retryable: true },
    });
    expect(ids(review.kept)).toEqual(['f4']);
    // Whatever claims to be done without a result is not done.
    expect(model(stampRun(partial), 'done').phase).toBe('interrupted');
    expect(model(stampRun(partial), 'done').failure?.message).toContain('no final result');
  });

  it('cancelled: no terminal event and an idle hook', () => {
    expect(model(stampRun(partial), 'idle')).toMatchObject({ phase: 'cancelled', live: null, failure: null });
  });

  it('believes the terminal event over the status', () => {
    expect(model(singleRun(), 'running')).toMatchObject({ phase: 'done', live: null });
    expect(of([...partial, failure()], 'running').phase).toBe('failed');
  });

  it('ignores everything after the first terminal event', () => {
    const late = of([
      ...SINGLE_INPUTS,
      done({ findingCount: 2 }),
      ...report('step-2', 'late', makeFinding({ id: 'f9' })),
      verdict('f1', 'dropped', 'Too late.'),
      failure(),
      done({ overallScore: 10 }),
    ]);
    expectConsistent(late);
    expect(late).toMatchObject({ phase: 'done', score: 3, failure: null });
    expect(ids(late.kept)).toEqual(['f1', 'f4']);
    expect(late.timeline?.error).toBeNull();
    expect(of([failure(), done()], 'error').phase).toBe('failed');
  });

  it('knows a run is simulated before, and without, its done event', () => {
    const events = stampRun(partial);
    expect(buildReviewModel({ events, status: 'running', error: null, simulated: true }).simulated).toBe(true);
    expect(buildReviewModel({ events, status: 'running', error: null, simulated: null }).simulated).toBe(false);
    expect(
      buildReviewModel({ events: stampRun([...partial, failure()]), status: 'error', error: null, simulated: true }).simulated,
    ).toBe(true);
    // The run's own word is final.
    expect(buildReviewModel({ events: singleRun({ simulated: true }), status: 'done', error: null, simulated: false }).simulated).toBe(true);
  });
});

/* ---- Live status ---------------------------------------------------------------------------------------------------- */

describe('live status', () => {
  const live = (events: readonly RunEvent[]) => model(events, 'running').live!;

  it('starts before the first review step, without guessing who reviews', () => {
    expect(live([])).toEqual({ stage: 'starting', label: 'Starting', next: null, agents: [] });
    expect(live(richRun('source'))).toMatchObject({ stage: 'starting', agents: [] });
  });

  it('names each stage and what comes next', () => {
    expect(live(richRun('review'))).toMatchObject({
      stage: 'reviewing',
      label: 'Reviewing',
      next: 'Next: merge duplicates, verify each finding, run proofs if a sandbox is available.',
    });
    expect(live(richRun('merge'))).toMatchObject({
      stage: 'merging',
      label: 'Merging duplicates',
      next: 'Next: verify each finding, run proofs if a sandbox is available.',
    });
    // 8 reported, 1 merged.
    expect(live(richRun('verify'))).toMatchObject({
      stage: 'verifying',
      label: 'Verifying 7 findings',
      next: 'Next: run proofs if a sandbox is available.',
    });
    expect(live(richRun('sandbox'))).toMatchObject({ stage: 'proving', label: 'Running the proof for f4', next: null });
  });

  it('shows one reviewer, and no next stage, for a single-agent run', () => {
    expect(live(stampRun(SINGLE_INPUTS.slice(0, 9)))).toEqual({
      stage: 'reviewing',
      label: 'Reviewing',
      next: null,
      agents: [
        { id: 'reviewer', label: 'Reviewer', action: 'Reporting a finding', target: null, findingCount: 1, finished: false },
      ],
    });
    expect(live(stampRun(SINGLE_INPUTS)).agents).toEqual([
      { id: 'reviewer', label: 'Reviewer', action: 'Finished', target: null, findingCount: 2, finished: true },
    ]);
  });

  it('lists the specialists in roster order, with what each is doing', () => {
    const events = stampRun([
      step('performance/1', 'Step 1', 'review', 'performance'),
      step('correctness/1', 'Step 1', 'review', 'correctness'),
      step('security/1', 'Step 1', 'review', 'security'),
      step('extra/1', 'Step 1', 'review', 'extra-agent'),
      step('maintainability/1', 'Step 1', 'review', 'maintainability'),
      ...report('security/1', 'c1', RICH_FINDINGS.f1),
      ...finish('security/1', 'c2'),
      call('correctness/1', 'c1', 'read_file', { path: 'src/routes/projects.js', startLine: null, endLine: null }),
      call('performance/1', 'c1', 'search_code', { query: ' db.query ', path: 'src' }),
      call('extra/1', 'c1', 'run_tests', {}),
    ]);
    expect(live(events).agents).toEqual([
      { id: 'security', label: 'Security', action: 'Finished', target: null, findingCount: 1, finished: true },
      { id: 'correctness', label: 'Correctness', action: 'Reading', target: 'projects.js', findingCount: 0, finished: false },
      { id: 'performance', label: 'Performance', action: 'Searching', target: 'db.query', findingCount: 0, finished: false },
      { id: 'maintainability', label: 'Maintainability', action: 'Starting', target: null, findingCount: 0, finished: false },
      { id: 'extra-agent', label: 'extra-agent', action: 'Running', target: 'run_tests', findingCount: 0, finished: false },
    ]);
  });

  it('keeps the last action while the model thinks, and finishes everyone once the next stage starts', () => {
    const reading = [step('security/1', 'Step 1', 'review', 'security'), ...read('security/1', 'c1', 'src/a.js', 1, 9), step('security/2', 'Step 2', 'review', 'security')];
    expect(live(stampRun(reading)).agents[0]).toMatchObject({ action: 'Reading', target: 'a.js', finished: false });
    // Stopped by a limit: it never called finish.
    expect(live(stampRun([...reading, step('merge', 'Merging specialist findings', 'other')])).agents[0]).toMatchObject({
      action: 'Finished',
      finished: true,
    });
  });

  it('describes every tool, with or without a usable input', () => {
    const action = (name: string, input: unknown) => {
      const { action: word, target } = live(stampRun([step('s', 'Step 1', 'review'), call('s', 'c', name, input)])).agents[0];
      return [word, target];
    };
    expect(action('get_pr_diff', {})).toEqual(['Reading the diff', null]);
    expect(action('list_files', { path: 'src' })).toEqual(['Listing files', null]);
    expect(action('read_file', { path: 7 })).toEqual(['Reading a file', null]);
    expect(action('read_file', null)).toEqual(['Reading a file', null]);
    expect(action('search_code', { query: '  ' })).toEqual(['Searching the code', null]);
    expect(action('finish', {})).toEqual(['Finishing', null]);
  });

  it('never names a proof for a finding the run did not report', () => {
    const steps = [step('s', 'Step 1', 'review'), step('sandbox-f77', 'Sandbox proof for f77', 'sandbox')];
    expect(live(stampRun(steps))).toMatchObject({ stage: 'proving', label: 'Running a proof' });
  });

  it('keeps the stage through steps of a kind it cannot place', () => {
    expect(live(stampRun([step('s', 'Step 1', 'review'), step('x', 'Cooling down', 'other')])).stage).toBe('reviewing');
    expect(live(stampRun([step('s', 'Step 1', 'review'), step('t', 'Fetching more', 'tool')])).stage).toBe('reviewing');
  });
});

/* ---- Files the reviewer opened ---------------------------------------------------------------------------------------- */

describe('opened files', () => {
  const opened = (...inputs: RunEventInput[]) => of([step('s', 'Step 1', 'review'), ...inputs], 'running').openedFiles;

  it('lists files in first-read order, only for reads that worked', () => {
    expect(
      opened(
        ...read('s', '1', 'src/b.js', 1, 80, 120),
        call('s', '2', 'read_file', { path: 'missing.js', startLine: null, endLine: null }),
        result('s', '2', 'read_file', 'The file was not found in this source.', false),
        ...read('s', '3', 'src/a.js', 1, 9),
        call('s', '4', 'search_code', { query: 'x', path: null }),
        result('s', '4', 'search_code', 'Read src/fake.js lines 1-2 of 2'),
        call('s', '5', 'read_file', { path: 'src/open.js', startLine: null, endLine: null }), // no result yet
      ),
    ).toEqual([
      { path: 'src/b.js', startLine: 1, endLine: 80 },
      { path: 'src/a.js', startLine: 1, endLine: 9 },
      { path: 'src/open.js', startLine: null, endLine: null, reading: true },
    ]);
  });

  it('lists a file as soon as its read starts, and keeps its place when parallel reads end in another order', () => {
    const start = (id: string, path: string) => call('s', id, 'read_file', { path, startLine: null, endLine: null });
    const end = (id: string, path: string) => result('s', id, 'read_file', `Read ${path} lines 1-9 of 9`);
    const reading = (path: string) => ({ path, startLine: null, endLine: null, reading: true });
    const was = (path: string) => ({ path, startLine: 1, endLine: 9 });

    expect(opened(start('1', './a.js'), start('2', 'b.js'))).toEqual([reading('a.js'), reading('b.js')]);
    expect(opened(start('1', './a.js'), start('2', 'b.js'), end('2', 'b.js'))).toEqual([reading('a.js'), was('b.js')]);
    // Another read of a file that was read already changes nothing until it ends.
    expect(opened(start('1', 'a.js'), end('1', 'a.js'), start('2', 'a.js'))).toEqual([was('a.js')]);
    // Failed: gone again.
    expect(opened(start('1', 'a.js'), result('s', '1', 'read_file', 'Not found.', false))).toEqual([]);
  });

  it('says of no file that it is being read once the run is over', () => {
    const events = [step('s', 'Step 1', 'review'), call('s', '1', 'read_file', { path: 'a.js' })];
    expect(of(events, 'running').openedFiles).toHaveLength(1);
    for (const status of ['idle', 'error'] as const) expect(of(events, status).openedFiles).toEqual([]);
  });

  it('joins reads that meet, and claims no range when they leave a gap', () => {
    expect(opened(...read('s', '1', 'a.js', 1, 80, 200), ...read('s', '2', 'a.js', 81, 120, 200))).toEqual([
      { path: 'a.js', startLine: 1, endLine: 120 },
    ]);
    expect(opened(...read('s', '1', 'a.js', 40, 60, 200), ...read('s', '2', 'a.js', 1, 50, 200))).toEqual([
      { path: 'a.js', startLine: 1, endLine: 60 },
    ]);
    expect(opened(...read('s', '1', 'a.js', 1, 80, 200), ...read('s', '2', 'a.js', 150, 200, 200))).toEqual([
      { path: 'a.js', startLine: null, endLine: null },
    ]);
  });

  it('reads the odd summaries core writes, and falls back to the call\u2019s input', () => {
    const one = (summary: string, input: unknown = { path: './src/a b.js' }) =>
      opened(call('s', '1', 'read_file', input), result('s', '1', 'read_file', summary));
    expect(one('Read src/a b.js lines 3-9 of 40 (output limit)')).toEqual([{ path: 'src/a b.js', startLine: 3, endLine: 9 }]);
    expect(one('Read min.js line 1 of 1 (cut, output limit)')).toEqual([{ path: 'min.js', startLine: 1, endLine: 1 }]);
    expect(one('Read src/a b.js (empty file)')).toEqual([{ path: 'src/a b.js', startLine: null, endLine: null }]);
    expect(one('Something new', { path: 5 })).toEqual([]);
    // A path that imitates the rest of the sentence stays a path.
    expect(one('Read a lines 1-2 of 3 lines 4-5 of 6')).toEqual([{ path: 'a lines 1-2 of 3', startLine: 4, endLine: 5 }]);
  });
});

/* ---- Odd, hostile and out-of-order input ------------------------------------------------------------------------------- */

describe('hostile and out-of-order input', () => {
  it('changes nothing for events about findings the run never reported', () => {
    const review = of([
      step('security/1', 'Step 1', 'review', 'security'),
      ...report('security/1', 'c1', RICH_FINDINGS.f1),
      verdict('f99', 'dropped', 'Who is this?', 'verify'),
      mergedInto('__proto__', 'f1'),
      sandboxRun('f98', 'repro', 1),
      verdict('f1', 'kept', 'Checked.', 'verify'),
      done({ mode: 'multi-agent' }),
    ]);
    expectConsistent(review);
    expect(review.tally).toEqual({ reported: 1, merged: 0, dropped: 0, kept: 1 });
    expect(byId(review, 'f1')).toMatchObject({ verification: 'verified', proof: null });
  });

  it('accepts verdicts and proofs that arrive before their finding', () => {
    const review = of([
      verdict('f1', 'kept', 'Checked early.', 'verify'),
      mergedInto('f3', 'f1'),
      sandboxRun('f1', 'repro', 1),
      sandboxRun('f1', 'fix', 0),
      ...report('late/1', 'c1', RICH_FINDINGS.f3),
      ...report('late/1', 'c2', RICH_FINDINGS.f1),
      done({ mode: 'multi-agent' }),
    ]);
    expectConsistent(review);
    expect(byId(review, 'f1')).toMatchObject({ verification: 'verified', proof: { status: 'proven' } });
    expect(byId(review, 'f3')).toMatchObject({ verification: 'merged', mergedInto: 'f1' });
  });

  it.each([
    ['a finding that is not there', 'Duplicate of f42 (same file).'],
    ['itself', 'Duplicate of f3 (same file).'],
    ['markup', 'Duplicate of <b>f1</b>'],
    ['nothing', 'They look alike.'],
  ])('links a merged finding to no other when the reason names %s', (_what, reason) => {
    const review = of([
      ...report('s', 'c1', RICH_FINDINGS.f1),
      ...report('s', 'c2', RICH_FINDINGS.f3),
      verdict('f3', 'dropped', reason, 'merge'),
      done(),
    ]);
    const f3 = byId(review, 'f3');
    expect(f3).toMatchObject({ verification: 'merged', mergedInto: null, reason });
    expect(verificationLabel(f3)).toBe('Merged as a duplicate');
  });

  it('lets the latest verdict win, but never reads a merge step\u2019s "kept" as verified', () => {
    const f1 = report('s', 'c1', RICH_FINDINGS.f1);
    expect(byId(of([...f1, mergedInto('f1', 'f1'), verdict('f1', 'kept', 'Checked.', 'verify'), done()]), 'f1').verification).toBe('verified');
    const keptByMerge = [...f1, verdict('f1', 'kept', 'Not a duplicate.', 'merge')];
    expect(byId(of(keptByMerge, 'running'), 'f1').verification).toBe('unchecked');
    expect(byId(of([...keptByMerge, done()]), 'f1')).toMatchObject({ verification: 'not_verified', reason: null });
  });

  it('keeps one row for a finding reported twice, with the latest text', () => {
    const review = of([
      ...report('s', 'c1', RICH_FINDINGS.f1),
      ...report('s', 'c2', { ...RICH_FINDINGS.f1, severity: 'info', issue: 'Second thoughts' }),
      done(),
    ]);
    expectConsistent(review);
    expect(review.tally.reported).toBe(1);
    expect(review.kept[0].finding).toMatchObject({ severity: 'info', issue: 'Second thoughts' });
    expect(review.counts).toEqual({ critical: 0, warning: 0, info: 1 });
  });

  it('survives results without calls, unknown tools, reused call ids and odd inputs', () => {
    const review = of(
      [
        { type: 'finding', finding: RICH_FINDINGS.f2 },
        result('step-9', 'orphan', 'read_file', 'Read src/x.js lines 1-3 of 3'),
        call('step-9', 'c1', 'mystery_tool', [1, 2, 3]),
        result('step-9', 'c1', 'mystery_tool', '', false),
        call('step-9', 'c1', 'read_file', { path: { nested: true } }),
        result('step-9', 'c1', 'read_file', 'ok'),
      ],
      'running',
    );
    expectConsistent(review);
    expect(ids(review.kept)).toEqual(['f2']);
    expect(review.openedFiles).toEqual([{ path: 'src/x.js', startLine: 1, endLine: 3 }]);
  });

  it('keeps hostile text as it is, and never counts names from the object prototype', () => {
    const hostile = makeFinding({ id: 'constructor', issue: '<img src=x onerror="alert(1)">', file: '../../<b>x</b>.ts' });
    const odd = { ...makeFinding({ id: 'f2' }), severity: '__proto__', category: 'toString' } as unknown as FindingWithId;
    // Validated events cannot hold these values; a newer or broken producer might.
    const events = stampRun([{ type: 'finding', finding: hostile }]).concat([
      { ...stampRun([{ type: 'finding', finding: hostile }])[0], finding: odd } as RunEvent,
    ]);
    const review = model(events, 'running');
    expectConsistent(review);
    expect(byId(review, 'constructor').finding.issue).toBe('<img src=x onerror="alert(1)">');
    expect(review.counts).toEqual({ critical: 0, warning: 1, info: 0 });
    expect(ids(review.kept)).toEqual(['constructor', 'f2']);
    expect(filterOptions(review, NO_FILTERS).category.find((option) => option.value === 'toString')).toEqual({
      value: 'toString',
      label: 'toString',
      count: 1,
    });
  });

  it('stays consistent for the rich run in any order of its events', () => {
    const events = richRun('sandbox');
    // A small fixed-seed generator, so a failure can be repeated.
    let seed = 42;
    const random = () => ((seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648);
    for (let round = 0; round < 50; round += 1) {
      const shuffled = events
        .map((event) => ({ event, key: random() }))
        .sort((a, b) => a.key - b.key)
        .map(({ event }) => event);
      for (const status of ['running', 'idle', 'error'] as const) {
        const review = model(shuffled, status);
        expectConsistent(review);
        expect(review.tally).toEqual({ reported: 8, merged: 1, dropped: 1, kept: 6 });
        expect(ids(review.kept)).toEqual(['f1', 'f8', 'f4', 'f2', 'f5', 'f7']);
        expect(byId(review, 'f3').mergedInto).toBe('f1');
      }
    }
  });

  it('never changes its input', () => {
    const events = richRun();
    const before = structuredClone(events);
    model(events);
    expect(events).toEqual(before);
  });
});

describe('identity', () => {
  it('hands out the same object while nothing about a finding changed, and a new one when something did', () => {
    const events = richRun();
    const verifyAt = events.findIndex((event) => event.type === 'verdict' && event.findingId === 'f2');
    const before = model(events.slice(0, verifyAt), 'running');
    const after = model(events.slice(0, verifyAt + 1), 'running');
    expect(byId(after, 'f1')).toBe(byId(before, 'f1'));
    expect(byId(before, 'f2').verification).toBe('unchecked');
    expect(byId(after, 'f2')).not.toBe(byId(before, 'f2'));
    expect(byId(after, 'f2').verification).toBe('verified');
  });
});

/* ---- Snippets --------------------------------------------------------------------------------------------------------- */

const ANALYSIS: AnalyzeResponse = {
  summary: 'Two problems.',
  overallScore: 4,
  findings: [
    makeFinding({ id: 'f1', severity: 'info', file: null, line: 9 }),
    makeFinding({ id: 'f2', severity: 'critical', file: null, line: 3, endLine: 5 }),
    makeFinding({ id: 'f3', severity: 'info', file: null, line: null }),
  ],
  improvedCode: null,
  simulated: true,
  provider: 'mock',
  model: 'mock-1',
};

describe('snippets', () => {
  it('has the tokens and the cost of a finished run, and no cost where the run gave none', () => {
    const model = (events: RunEvent[], status: 'running' | 'done' | 'error') => buildReviewModel({ events, status, error: null });
    const paid = singleRun({ costUsd: 0.0371 });
    expect(model(paid, 'done')).toMatchObject({ usage: { inputTokens: 84_210, outputTokens: 6_120 }, costUsd: 0.0371 });
    expect(model(singleRun({ costUsd: 0 }), 'done').costUsd).toBe(0);
    expect(model(singleRun(), 'done').costUsd).toBeNull();
    expect(model(paid.slice(0, -1), 'running')).toMatchObject({ usage: null, costUsd: null });
    expect(model(stampRun([...SINGLE_INPUTS, failure()]), 'error')).toMatchObject({ usage: null, costUsd: null });
  });

  it('modelFromAnalysis: a finished review without events or verification', () => {
    const review = modelFromAnalysis(ANALYSIS);
    expectConsistent(review);
    expect(ids(review.kept)).toEqual(['f2', 'f3', 'f1']);
    expect(review).toMatchObject({
      phase: 'done',
      multiAgent: false,
      counts: { critical: 1, warning: 0, info: 2 },
      timeline: null,
      done: null,
      failure: null,
      summary: 'Two problems.',
      score: 4,
      simulated: true,
      reviewer: { provider: 'mock', model: 'mock-1' },
      usage: null,
      costUsd: null,
    });
    const usage = { inputTokens: 900, outputTokens: 120 };
    expect(modelFromAnalysis({ ...ANALYSIS, usage, costUsd: 0.012 })).toMatchObject({ usage, costUsd: 0.012 });
    expect(review.kept.every((view) => view.verification === 'none')).toBe(true);
    // Nothing to choose from: every finding is in the one snippet, and nothing verified it.
    expect(filterOptions(review, NO_FILTERS)).toMatchObject({ file: [], status: [] });
    expect(ANALYSIS.findings.map((finding) => finding.id)).toEqual(['f1', 'f2', 'f3']); // input left alone
  });

  it('runningSnippetModel: only the phase is known', () => {
    const review = runningSnippetModel();
    expectConsistent(review);
    expect(review).toMatchObject({
      phase: 'running',
      timeline: null,
      live: { stage: 'reviewing', label: 'Reviewing your code', next: null, agents: [] },
    });
  });
});

/* ---- Filters ------------------------------------------------------------------------------------------------------------ */

describe('filters', () => {
  const review = model(richRun());
  const filters = (overrides: Partial<Record<keyof FindingFilters, string[]>>): FindingFilters => ({
    severity: new Set(overrides.severity) as FindingFilters['severity'],
    category: new Set(overrides.category),
    file: new Set(overrides.file),
    status: new Set(overrides.status) as FindingFilters['status'],
    handled: new Set(overrides.handled) as FindingFilters['handled'],
  });
  const shown = (overrides: Parameters<typeof filters>[0]) => ids(filterFindings(review, filters(overrides)));
  const counts = (options: { value: string; count: number }[]) =>
    Object.fromEntries(options.map(({ value, count }) => [value, count]));

  it('shows the kept findings without a filter', () => {
    expect(filterFindings(review, NO_FILTERS)).toEqual(review.kept);
  });

  it('combines controls with "and", and values of one control with "or"', () => {
    expect(shown({ severity: ['critical', 'warning'] })).toEqual(['f1', 'f8', 'f4']);
    expect(shown({ severity: ['info'], category: ['security'] })).toEqual(['f2']);
    expect(shown({ file: ['src/routes/projects.js'] })).toEqual(['f4', 'f5', 'f7']);
    expect(shown({ file: ['src/routes/projects.js'], severity: ['critical'] })).toEqual([]);
  });

  it('matches a status against the proof or the verdict', () => {
    expect(shown({ status: ['proven'] })).toEqual(['f1']);
    expect(shown({ status: ['proven', 'not_verified'] })).toEqual(['f1', 'f5']);
    expect(shown({ status: ['verified'] })).toEqual(['f1', 'f8', 'f4', 'f2', 'f7']);
  });

  it('lets merged and dropped findings in only when they are asked for, in list order', () => {
    expect(shown({ status: ['merged'] })).toEqual(['f3']);
    expect(shown({ status: ['dropped'] })).toEqual(['f6']);
    expect(shown({ status: ['merged', 'dropped', 'fix_failed'] })).toEqual(['f3', 'f6', 'f4']);
    expect(shown({ status: ['merged'], severity: ['info'] })).toEqual([]);
  });

  it('never shows a dropped finding because of its proof', () => {
    const dropped = of([
      ...report('s', 'c1', RICH_FINDINGS.f1),
      sandboxRun('f1', 'repro', 1),
      sandboxRun('f1', 'fix', 0),
      verdict('f1', 'dropped', 'Not reachable.', 'verify'),
      done(),
    ]);
    expect(filterFindings(dropped, filters({ status: ['proven'] }))).toEqual([]);
    expect(counts(filterOptions(dropped, NO_FILTERS).status)).toEqual({ dropped: 1 });
  });

  it('offers severities and categories with zeros, files by path, and the statuses that occur', () => {
    const options = filterOptions(review, NO_FILTERS);
    expect(options.severity).toEqual([
      { value: 'critical', label: 'Critical', count: 1 },
      { value: 'warning', label: 'Warning', count: 2 },
      { value: 'info', label: 'Info', count: 3 },
    ]);
    expect(options.category.map((option) => option.value)).toEqual([...FINDING_CATEGORIES]);
    expect(counts(options.category)).toEqual({ bug: 1, security: 2, performance: 1, best_practice: 1, refactoring: 1 });
    expect(options.file.map(({ value, count }) => [value, count])).toEqual([
      ['src/config.js', 1],
      ['src/middleware/auth.js', 2],
      ['src/routes/projects.js', 3],
    ]);
    expect(options.status.map(({ label, count }) => [label, count])).toEqual([
      ['Proven', 1],
      ['Fix failed', 1],
      ['Verified', 5],
      ['Not verified', 1],
      ['Merged', 1],
      ['Dropped by verifier', 1],
    ]);
    // Zero findings: still every severity and category, and nothing to choose from elsewhere.
    const empty = filterOptions(of([done({ findingCount: 0 })]), NO_FILTERS);
    expect(empty.severity.map((option) => option.count)).toEqual([0, 0, 0]);
    expect(empty.category).toHaveLength(FINDING_CATEGORIES.length);
    expect(empty).toMatchObject({ file: [], status: [] });
  });

  it('counts each control with the other filters but not its own', () => {
    const options = filterOptions(review, filters({ severity: ['info'], file: ['src/routes/projects.js'] }));
    expect(counts(options.severity)).toEqual({ critical: 0, warning: 1, info: 2 });
    expect(counts(options.file)).toEqual({ 'src/config.js': 0, 'src/middleware/auth.js': 1, 'src/routes/projects.js': 2 });
    expect(counts(options.category)).toEqual({ bug: 0, security: 0, performance: 1, best_practice: 0, refactoring: 1 });
    expect(counts(options.status)).toMatchObject({ proven: 0, verified: 1, not_verified: 1 });
  });

  it('adds the files of merged and dropped findings only when those are shown', () => {
    const files = (status: string[]) => filterOptions(review, filters({ status })).file.map((option) => option.value);
    expect(files([])).not.toContain('src/routes/internal.js');
    expect(files(['dropped'])).toContain('src/routes/internal.js');
  });

  it('counts what a choice would show', () => {
    const chosen = filters({ severity: ['warning', 'info'] });
    const options = filterOptions(review, chosen);
    for (const control of ['category', 'file', 'status'] as const) {
      for (const { value, count } of options[control]) {
        expect(filterFindings(review, { ...chosen, [control]: new Set([value]) }), `${control}=${value}`).toHaveLength(count);
      }
    }
  });

  it('keeps a selected value on offer when it no longer occurs, so it can be cleared', () => {
    const options = filterOptions(review, filters({ status: ['unchecked'], file: ['src/gone.js'] }));
    expect(options.status).toContainEqual({ value: 'unchecked', label: 'Not checked yet', count: 0 });
    expect(options.file).toContainEqual({ value: 'src/gone.js', label: 'src/gone.js', count: 0 });
  });

  it('hides the status menu until there is a verdict or a proof', () => {
    expect(filterOptions(model(singleRun()), NO_FILTERS).status).toEqual([]);
    expect(filterOptions(model(richRun('review'), 'running'), NO_FILTERS).status).toEqual([]);
    expect(counts(filterOptions(model(richRun('merge'), 'running'), NO_FILTERS).status)).toEqual({ unchecked: 7, merged: 1 });
  });

  it('narrows by what the owner made of a finding, only where that is known', () => {
    const statusOf: StatusOf = (id) => (id === 'f1' || id === 'f3' ? 'resolved' : id === 'f8' ? 'dismissed' : 'open');
    const handled = (values: string[], more: Parameters<typeof filters>[0] = {}) =>
      ids(filterFindings(review, filters({ handled: values, ...more }), statusOf));
    expect(handled(['resolved'])).toEqual(['f1']);
    expect(handled(['open'])).toEqual(['f4', 'f2', 'f5', 'f7']);
    expect(handled(['resolved', 'dismissed'], { severity: ['warning'] })).toEqual(['f8']);
    // Nobody can handle a finding that left the result.
    expect(handled(['open', 'resolved'], { status: ['merged', 'dropped'] })).toEqual([]);
    expect(shown({ handled: ['resolved'] })).toEqual(ids(review.kept));

    const options = filterOptions(review, filters({ severity: ['critical', 'warning'], handled: ['dismissed'] }), statusOf);
    expect(options.handled).toEqual([
      { value: 'open', label: 'Open', count: 1 },
      { value: 'resolved', label: 'Resolved', count: 1 },
      { value: 'dismissed', label: 'Dismissed', count: 1 },
    ]);
    expect(counts(options.severity)).toEqual({ critical: 0, warning: 1, info: 0 });
    expect(filterOptions(review, NO_FILTERS).handled).toEqual([]);
  });

  it('offers findings without a file next to those with one', () => {
    const general = makeFinding({ id: 'f9', file: null, line: null });
    const mixed = of([...report('s', 'c1', general), ...report('s', 'c2', RICH_FINDINGS.f1), done()]);
    expect(filterOptions(mixed, NO_FILTERS).file[0]).toEqual({ value: NO_FILE, label: 'No file', count: 1 });
    expect(ids(filterFindings(mixed, filters({ file: [NO_FILE] })))).toEqual(['f9']);
  });
});
