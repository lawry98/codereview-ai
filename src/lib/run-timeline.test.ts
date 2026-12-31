import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { NOT_VERIFIED_PREFIX as CORE_NOT_VERIFIED_PREFIX } from '@/core/agent/verifier';
import { mergeDuplicateReason } from '@/core/agent/merge';
import type { RunEventInput } from '@/core/events';
import { RunRecordingSchema } from '@/core/runs/recording';
import {
  buildTimeline,
  describeToolInput,
  laneFinished,
  laneHasOpenCall,
  NOT_VERIFIED_PREFIX,
  RUN_STEP_ID,
  specialistLabel,
  verdictLabel,
  type CallView,
  type StepView,
  type TimelineView,
  type VerdictEvent,
} from '@/lib/run-timeline';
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
  singleRun,
  SINGLE_INPUTS,
  stampRun,
  step,
  verdict,
} from '@/test/run-fixtures';

const fold = (...inputs: RunEventInput[]) => buildTimeline(stampRun(inputs));
const stepOf = (view: TimelineView, stepId: string): StepView => {
  const found = view.steps.find((candidate) => candidate.stepId === stepId);
  if (!found) throw new Error(`No step ${stepId}`);
  return found;
};
const callsOf = (row: StepView): CallView[] => row.items.filter((item): item is CallView => item.type === 'call');
const lanesOf = (view: TimelineView) => view.entries.flatMap((entry) => (entry.type === 'lanes' ? entry.lanes : []));

describe('buildTimeline', () => {
  it('folds a single-agent run into its steps, calls, results and findings', () => {
    const view = buildTimeline(singleRun());

    expect(view.steps.map((row) => [row.stepId, row.label, row.kind])).toEqual([
      ['source', 'Fetching acme/projects-api#42', 'tool'],
      ['step-1', 'Step 1', 'review'],
      ['step-2', 'Step 2', 'review'],
      ['step-3', 'Step 3', 'review'],
    ]);
    expect(view.entries).toHaveLength(4);
    expect(view.entries.every((entry) => entry.type === 'step')).toBe(true);
    const [readCall] = callsOf(stepOf(view, 'step-1'));
    expect(readCall).toMatchObject({ name: 'read_file', result: { ok: true, summary: 'Read src/middleware/auth.js lines 1-40 of 40' } });
    expect(callsOf(stepOf(view, 'step-2')).map((item) => item.findings.map((finding) => finding.id))).toEqual([['f4'], ['f1']]);
    expect(view.findings.map((finding) => finding.id)).toEqual(['f4', 'f1']); // first-seen order
    expect(view).toMatchObject({ hasOpenCall: false, error: null });
    expect(view.done?.overallScore).toBe(3);
    expect(view.findingAgents.size).toBe(0);
  });

  it('knows a call without its result is still open', () => {
    const view = fold(...SINGLE_INPUTS.slice(0, 3));
    expect(view.hasOpenCall).toBe(true);
    expect(callsOf(stepOf(view, 'step-1'))[0].result).toBeNull();
  });

  it('gives each specialist a lane where the first of their steps started, in first-seen order', () => {
    const view = fold(
      step('source', 'Fetching acme/shop#7', 'tool'),
      step('correctness/step-1', 'Step 1', 'review', 'correctness'),
      step('security/step-1', 'Step 1', 'review', 'security'),
      ...finish('security/step-1', 'c1'),
      step('correctness/step-2', 'Step 2', 'review', 'correctness'),
      call('correctness/step-2', 'c1', 'list_files'),
      step('merge', 'Merging specialist findings', 'other'),
    );
    expect(view.entries.map((entry) => entry.type)).toEqual(['step', 'lanes', 'step']);
    const lanes = lanesOf(view);
    expect(lanes.map((lane) => [lane.agent, lane.label, lane.steps.length])).toEqual([
      ['correctness', 'Correctness', 2],
      ['security', 'Security', 1],
    ]);
    expect(lanes.map(laneHasOpenCall)).toEqual([true, false]);
    expect(lanes.map(laneFinished)).toEqual([false, true]);
  });

  it('attaches findings to their own lane although every specialist reuses the same call ids', () => {
    // Interleaved, as parallel loops emit them. The result right after a finding says which of the calls was meant.
    const view = fold(
      step('correctness/1', 'Step 1', 'review', 'correctness'),
      step('security/1', 'Step 1', 'review', 'security'),
      step('maintainability/1', 'Step 1', 'review', 'maintainability'),
      call('security/1', 'mock_1_1', 'report_finding'),
      call('correctness/1', 'mock_1_1', 'report_finding'),
      call('maintainability/1', 'mock_1_1', 'report_finding'),
      { type: 'finding', finding: RICH_FINDINGS.f3, callId: 'mock_1_1' },
      result('correctness/1', 'mock_1_1', 'report_finding', 'Recorded f3'),
      { type: 'finding', finding: RICH_FINDINGS.f1, callId: 'mock_1_1' },
      result('security/1', 'mock_1_1', 'report_finding', 'Recorded f1'),
      { type: 'finding', finding: RICH_FINDINGS.f7, callId: 'mock_1_1' },
      result('maintainability/1', 'mock_1_1', 'report_finding', 'Recorded f7'),
    );
    expect(Object.fromEntries(view.findingAgents)).toEqual({ f3: 'correctness', f1: 'security', f7: 'maintainability' });
    expect(lanesOf(view).map((lane) => lane.findingCount)).toEqual([1, 1, 1]);
  });

  it('attaches findings without a call id by order (older recordings), and with one to the call it names', () => {
    const view = fold(
      step('step-1', 'Step 1', 'review'),
      call('step-1', 'c1', 'report_finding'),
      call('step-1', 'c2', 'report_finding'),
      { type: 'finding', finding: RICH_FINDINGS.f1 },
      { type: 'finding', finding: RICH_FINDINGS.f2, callId: 'c1' },
      result('step-1', 'c1', 'report_finding', 'Recorded f2'),
      result('step-1', 'c2', 'report_finding', 'Recorded f1'),
    );
    expect(callsOf(stepOf(view, 'step-1')).map((item) => item.findings.map((finding) => finding.id))).toEqual([['f2'], ['f1']]);
  });

  it('joins a proof\u2019s runs in one step, and starts a new attempt when a phase repeats', () => {
    const view = fold(
      step('sandbox-f1', 'Sandbox proof for f1', 'sandbox'),
      sandboxRun('f1', 'repro', 1),
      sandboxRun('f1', 'fix', 0),
      sandboxRun('f1', 'repro', 0),
      step('sandbox-f4', 'Sandbox proof for f4', 'sandbox'),
      sandboxRun('f4', 'fix', 0),
    );
    const attempts = stepOf(view, 'sandbox-f1').items;
    expect(attempts).toHaveLength(2);
    expect(attempts[0]).toMatchObject({ type: 'proof', proof: { repro: { exitCode: 1 }, fix: { exitCode: 0 } } });
    expect(view.proofs.get('f1')).toMatchObject({ repro: { exitCode: 0 }, fix: null }); // the latest one
    expect(view.proofs.get('f4')).toMatchObject({ repro: null, fix: { exitCode: 0 } });
  });

  it('tolerates results without calls, unknown tools, odd inputs and events before any step', () => {
    const view = fold(
      { type: 'finding', finding: RICH_FINDINGS.f1 },
      sandboxRun('f9', 'fix', 0),
      result('step-9', 'orphan', 'read_file', 'Orphan result'),
      call('step-9', 'c1', 'mystery_tool', [1, 2, 3]),
      result('step-9', 'c1', 'mystery_tool', '', false),
      failure(),
    );
    expect(view.steps.map((row) => [row.stepId, row.label])).toEqual([
      [RUN_STEP_ID, 'Run'],
      ['step-9', 'step-9'],
    ]);
    expect(stepOf(view, RUN_STEP_ID).items.map((item) => item.type)).toEqual(['finding', 'proof']);
    expect(callsOf(stepOf(view, 'step-9'))[0]).toMatchObject({ callId: 'orphan', input: undefined, result: { summary: 'Orphan result' } });
    expect(view.error?.code).toBe('provider_error');
  });

  it('degrades on unknown agents, unknown findings, unknown call ids and hostile strings', () => {
    const hostile = makeFinding({ id: 'f1', issue: '<img src=x onerror="alert(1)">', file: '<b>x</b>.ts' });
    const stray = makeFinding({ id: 'f2' });
    const view = fold(
      step('custom/1', 'Step 1', 'review', 'custom-agent'),
      ...report('custom/1', 'k1', hostile),
      { type: 'finding', finding: stray, callId: 'nowhere' },
      verdict('f99', 'dropped', '<script>alert(1)</script>'),
      done(),
    );
    expect(lanesOf(view)).toMatchObject([{ agent: 'custom-agent', label: 'custom-agent', findingCount: 2 }]);
    expect(view.findings[0]).toEqual(hostile); // text is kept, not cleaned: the views render it as text
    // The stray one stays visible in the step it arrived in, with nobody named as its reporter.
    expect(stepOf(view, 'custom/1').items).toContainEqual({ type: 'finding', finding: stray });
    expect([...view.findingAgents]).toEqual([['f1', 'custom-agent']]);
    // A verdict about a finding nobody reported is kept as a row, and adds no finding.
    expect(view.verdicts.get('f99')?.decision).toBe('dropped');
    expect(view.findings.map((finding) => finding.id)).toEqual(['f1', 'f2']);
  });

  it('ignores an event type it does not know', () => {
    const [first] = stampRun([step('s', 'Step 1', 'review')]);
    const unknown = { ...first, type: 'coffee_break' } as unknown as typeof first;
    expect(buildTimeline([first, unknown]).steps).toHaveLength(1);
  });

  it('folds every bundled recording: each finding once, under a known specialist', () => {
    const dir = join(process.cwd(), 'demo/recordings');
    for (const name of readdirSync(dir).filter((file) => file.endsWith('.json'))) {
      const recording = RunRecordingSchema.parse(JSON.parse(readFileSync(join(dir, name), 'utf8')));
      const view = buildTimeline(recording.events);
      const reported = recording.events.filter((event) => event.type === 'finding').length;
      expect(view.findings, name).toHaveLength(reported);
      expect(view.findingAgents.size, name).toBe(reported);
      expect(lanesOf(view).map((lane) => lane.agent), name).toEqual(['security', 'correctness', 'performance', 'maintainability']);
      expect(lanesOf(view).every(laneFinished), name).toBe(true);
      expect(view.hasOpenCall, name).toBe(false);
    }
  });
});

describe('verdictLabel', () => {
  const labelOf = (input: RunEventInput) => verdictLabel(stampRun([input])[0] as VerdictEvent);

  it('names what happened to a finding', () => {
    expect(labelOf(mergedInto('f3', 'f1'))).toEqual({ text: 'Merged into f1', tone: 'merged' });
    expect(labelOf(verdict('f3', 'dropped', 'Duplicate of <b>f1</b>', 'merge'))).toEqual({ text: 'Merged as a duplicate', tone: 'merged' });
    expect(labelOf(verdict('f1', 'kept', 'Checked.'))).toEqual({ text: 'Verified', tone: 'verified' });
    expect(labelOf(verdict('f1', 'dropped', 'Intended.'))).toEqual({ text: 'Dropped by verifier', tone: 'dropped' });
    expect(labelOf(verdict('f1', 'kept', 'Not verified: no time left.'))).toEqual({ text: 'Not verified', tone: 'unverified' });
  });

  it('reads the texts core really writes', () => {
    expect(NOT_VERIFIED_PREFIX).toBe(CORE_NOT_VERIFIED_PREFIX);
    expect(labelOf(verdict('f10', 'dropped', mergeDuplicateReason('f2'), 'merge')).text).toBe('Merged into f2');
  });
});

describe('describeToolInput', () => {
  it.each([
    ['get_pr_diff', {}, ''],
    ['list_files', { path: 'src' }, 'src'],
    ['read_file', { path: 'src/a.ts', startLine: null, endLine: null }, 'src/a.ts'],
    ['read_file', { path: 'src/a.ts', startLine: 10, endLine: null }, 'src/a.ts:10-end'],
    ['read_file', { path: 42 }, '{"path":42}'],
    ['search_code', { query: 'eval(', path: null }, '"eval("'],
    ['search_code', { query: 'eval(', path: 'src' }, '"eval(" in src'],
    ['report_finding', { file: 'src/a.ts', line: 3, endLine: 5 }, 'src/a.ts:3-5'],
    ['finish', { overallScore: 4 }, 'score 4/10'],
    ['mystery_tool', [1, 2, 3], '[1,2,3]'],
    ['mystery_tool', { query: 'a\n  b' }, 'a b'],
    ['mystery_tool', null, ''],
  ])('%s %j -> %s', (name, input, text) => {
    expect(describeToolInput(name, input)).toBe(text);
  });

  it('survives an input that cannot be written as JSON', () => {
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(describeToolInput('mystery_tool', loop)).toBe('');
  });
});

describe('specialistLabel', () => {
  it('uses the roster name, or the raw id for an unknown agent', () => {
    expect(specialistLabel('security')).toBe('Security');
    expect(specialistLabel('custom-agent')).toBe('custom-agent');
  });
});

describe('the shared fixture', () => {
  it('is the run the UI tests think it is', () => {
    const view = buildTimeline(richRun());
    expect(lanesOf(view).map((lane) => [lane.agent, lane.findingCount])).toEqual([
      ['security', 2],
      ['correctness', 2],
      ['performance', 1],
      ['maintainability', 3],
    ]);
    expect(view.verdicts.size).toBe(8);
    expect([...view.proofs.keys()]).toEqual(['f1', 'f4']);
    expect(callsOf(stepOf(view, 'security/step-2'))[0].result?.summary).toBe('Read src/middleware/auth.js lines 1-40 of 40');
    expect(read('s', 'c', 'a.js', 1, 2)).toHaveLength(2);
  });
});
