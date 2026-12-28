import { describe, expect, it } from 'vitest';

import type { RunEventInput } from '@/core/events';
import { buildTimeline, type ToolResultEvent } from '@/lib/run-timeline';
import { call, makeFinding, read, report, result, richRun, sandboxRun, singleRun, stampRun, step, verdict } from '@/test/run-fixtures';

import { activitySections, callText, countCalls, foldRows, MAX_QUIET_ROWS, resultText, type TraceRow } from './activity-rows';

function sectionsOf(inputs: readonly RunEventInput[], running = false) {
  return activitySections(buildTimeline(stampRun(inputs)), running);
}

/** The rows of a single reviewer that made `count` uneventful calls, one per step. */
function quietRows(count: number, running = false): TraceRow[] {
  const inputs = Array.from({ length: count }, (_, index) => [
    step(`step-${index + 1}`, `Step ${index + 1}`, 'review'),
    ...read(`step-${index + 1}`, `c${index}`, `src/file-${index}.ts`, 1, 40),
  ]).flat();
  const [section] = sectionsOf(inputs, running);
  if (section.type !== 'steps') throw new Error('expected plain steps');
  return section.rows;
}

const ok = (summary: string): ToolResultEvent => ({
  v: 1, runId: 'r', seq: 0, ts: '2026-01-01T00:00:00.000Z', type: 'tool_result', stepId: 's', callId: 'c', name: 't', ok: true, summary,
});

describe('activitySections', () => {
  it('orders a multi-agent run as source, specialists, merge, verify and one section for all proofs', () => {
    const sections = activitySections(buildTimeline(richRun()), false);
    expect(sections.map((section) => (section.type === 'phase' ? section.title : section.type))).toEqual([
      'steps',
      'lanes',
      'Merging specialist findings',
      'Verifying 7 findings',
      'Sandbox proofs',
    ]);
    const phases = sections.flatMap((section) => (section.type === 'phase' ? [section] : []));
    expect(phases.map((phase) => phase.summary)).toEqual([
      '1 merged',
      '5 verified, 1 not verified, 1 dropped',
      '1 proven, 1 fix failed',
    ]);
    expect(phases[2].rows).toHaveLength(2);
    expect(countCalls(sections)).toEqual({ calls: 20, failed: 0 });
  });

  it('puts the step number on the first row of each step only', () => {
    const [section] = activitySections(buildTimeline(singleRun()), false);
    if (section.type !== 'steps') throw new Error('expected plain steps');
    expect(section.rows.map((row) => row.step)).toEqual([null, '1', '2', null, '3']);
  });

  it('keeps row ids while a run grows, so opened rows stay open', () => {
    const events = richRun();
    const ids = (count: number) =>
      activitySections(buildTimeline(events.slice(0, count)), true).flatMap((section) =>
        section.type === 'lanes' ? section.lanes.flatMap((lane) => lane.rows) : section.rows,
      ).filter((row) => row.type === 'call').map((row) => row.id);
    for (let count = 1; count < events.length; count += 1) {
      const next = new Set(ids(count + 1));
      expect(ids(count).filter((id) => !next.has(id))).toEqual([]);
    }
  });

  it('says that a specialist without a finish call stopped early once its phase is over', () => {
    const inputs = [step('security/step-1', 'Step 1', 'review', 'security'), ...read('security/step-1', 'c1', 'a.ts', 1, 3)];
    const lane = (list: readonly RunEventInput[], running: boolean) => {
      const section = sectionsOf(list, running).find((entry) => entry.type === 'lanes');
      return section?.type === 'lanes' ? section.lanes[0] : undefined;
    };
    expect(lane(inputs, true)?.state).toBe('working');
    expect(lane([...inputs, step('merge', 'Merging specialist findings', 'other')], true)?.state).toBe('ended');
    expect(lane(inputs, false)?.state).toBe('ended');
  });

  it('links a duplicate only to a finding this run reported', () => {
    const [, merge] = sectionsOf([
      ...report('step-1', 'c1', makeFinding({ id: 'f1' })),
      step('merge', 'Merging', 'other'),
      verdict('f1', 'dropped', 'Duplicate of f9 (same file).', 'merge'),
    ]);
    if (merge.type !== 'phase' || merge.rows[0].type !== 'verdict') throw new Error('expected a verdict row');
    expect(merge.rows[0].mergedInto).toBeNull();
    expect(merge.rows[0].finding?.id).toBe('f1');
  });

  it('names the finding of a proof that has no result yet', () => {
    const steps = [step('sandbox-f4', 'Sandbox proof for f4', 'sandbox')];
    const text = (running: boolean) => {
      const [section] = sectionsOf(steps, running);
      return section.type === 'phase' && section.rows[0].type === 'text' ? section.rows[0].text : null;
    };
    expect(text(true)).toBe('Running the test for f4');
    expect(text(false)).toBe('Sandbox proof for f4');
  });

  it('starts a new proof row for a repeated run of the same finding', () => {
    const [section] = sectionsOf([
      step('sandbox-f2', 'Sandbox proof for f2', 'sandbox'),
      sandboxRun('f2', 'repro', 1),
      sandboxRun('f2', 'repro', 0),
    ]);
    expect(section.type === 'phase' && section.summary).toBe('1 reproduced, 1 not reproduced');
  });
});

describe('foldRows', () => {
  it('folds the middle of a long run of uneventful calls and says what is in it', () => {
    const rows = foldRows(quietRows(20));
    expect(rows).toHaveLength(MAX_QUIET_ROWS);
    expect(rows.map((row) => (row.type === 'fold' ? `${row.rows.length}: ${row.summary}` : row.type))).toEqual([
      'call',
      '17: 17 reads',
      'call',
      'call',
    ]);
  });

  it('never gets shorter as calls arrive, and keeps the id of its fold', () => {
    const lengths = Array.from({ length: 24 }, (_, index) => foldRows(quietRows(index + 1, true)).length);
    expect(lengths).toEqual([...lengths].sort((a, b) => a - b));
    expect(Math.max(...lengths)).toBe(MAX_QUIET_ROWS);
    const foldId = (count: number) => foldRows(quietRows(count)).find((row) => row.type === 'fold')?.id;
    expect(foldId(24)).toBe(foldId(6));
  });

  it('never folds findings, failed calls or the finish call', () => {
    const inputs: RunEventInput[] = [];
    for (let index = 0; index < 12; index += 1) inputs.push(...read('step-1', `r${index}`, `a${index}.ts`, 1, 9));
    inputs.push(call('step-1', 'x', 'read_file', { path: 'gone.ts' }), result('step-1', 'x', 'read_file', 'File not found: gone.ts', false));
    for (let index = 0; index < 12; index += 1) inputs.push(...read('step-1', `s${index}`, `b${index}.ts`, 1, 9));
    inputs.push(...report('step-1', 'f', makeFinding({ id: 'f1' })), call('step-1', 'z', 'finish', {}), result('step-1', 'z', 'finish', 'Finished with score 4/10'));
    const [section] = sectionsOf(inputs);
    if (section.type !== 'phase') throw new Error('a step without step_started is a phase');
    const rows = foldRows(section.rows);
    expect(rows.filter((row) => row.type === 'fold')).toHaveLength(2);
    const shown = rows.flatMap((row) => (row.type === 'call' ? [row] : []));
    expect(shown.some((row) => row.result?.ok === false)).toBe(true);
    expect(shown.some((row) => row.finding?.id === 'f1')).toBe(true);
    expect(shown.at(-1)?.name).toBe('finish');
  });
});

describe('words', () => {
  it('says what a call did, and what it is doing while it waits', () => {
    const input = { path: 'src/db.js', startLine: 10, endLine: 20 };
    expect(callText('read_file', input, null, true)).toMatchObject({ action: 'Reading', target: 'src/db.js:10-20', isPath: true });
    expect(callText('read_file', input, ok('Read src/db.js lines 10-20 of 90'), false)).toMatchObject({ action: 'Read', target: 'src/db.js' });
    expect(callText('search_code', { query: 'eval(', path: 'src' }, null, false)).toMatchObject({ action: 'Searched for', target: 'eval(', rest: 'in src' });
    expect(callText('list_files', { path: null }, null, false)).toMatchObject({ action: 'Listed the files', target: null });
  });

  it('falls back to the tool name and the raw input for anything it does not know', () => {
    expect(callText('mystery_tool', [1, 2, 3], null, false)).toMatchObject({ action: 'Called', target: 'mystery_tool', rest: '[1,2,3]' });
    expect(callText('read_file', { path: 42 }, null, false)).toMatchObject({ target: 'read_file', rest: '{"path":42}' });
    expect(callText('constructor', undefined, null, true)).toMatchObject({ action: 'Calling', target: 'constructor', rest: null });
  });

  it('cuts a very long path or query in the row; opening the call shows all of it', () => {
    const path = `src/${'deeply-nested-directory/'.repeat(20)}file.ts`;
    const text = callText('read_file', { path, startLine: null, endLine: null }, null, true);
    expect(text.target!.length).toBeLessThanOrEqual(160);
    expect(text.target).toMatch(/^src\/deeply-nested-directory\/.*…$/);
    expect(callText('search_code', { query: 'x'.repeat(500), path: null }, null, false).target!.length).toBeLessThanOrEqual(160);
  });

  it('drops from a result only the words the row already says', () => {
    const input = { path: 'src/db.js' };
    expect(resultText('read_file', input, ok('Read src/db.js lines 1-80 of 120'))).toBe('Lines 1-80 of 120');
    expect(resultText('read_file', input, ok('Read src/db.js (empty file)'))).toBe('Empty file');
    expect(resultText('read_file', input, ok('Read other.js lines 1-2 of 2'))).toBe('Read other.js lines 1-2 of 2');
    expect(resultText('finish', {}, ok('Finished with score 4/10'))).toBe('Score 4/10');
    expect(resultText('read_file', input, { ...ok('File not found: src/db.js'), ok: false })).toBe('File not found: src/db.js');
    expect(resultText('x', {}, { ...ok(''), ok: false })).toBe('Failed');
  });
});
