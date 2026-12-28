// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearHashFinding, resolveSelection, setHashFinding, useHashFinding } from '@/components/workspace/use-selection';
import { buildReviewModel, filterFindings, NO_FILTERS, type FindingFilters } from '@/lib/review-model';
import { richRun } from '@/test/run-fixtures';

beforeEach(() => window.history.replaceState(null, '', '/r/demo?speed=2'));
afterEach(() => vi.restoreAllMocks());

describe('the finding in the address', () => {
  it('pushes or replaces the hash, keeps the rest of the address, and tells everyone who reads it', () => {
    const push = vi.spyOn(window.history, 'pushState');
    const replace = vi.spyOn(window.history, 'replaceState');
    const { result } = renderHook(() => useHashFinding());
    expect(result.current).toBeNull();

    act(() => setHashFinding('f4', 'push'));
    expect(result.current).toBe('f4');
    expect(window.location.href).toMatch(/\/r\/demo\?speed=2#f4$/);
    act(() => setHashFinding('f4', 'push')); // the same again adds nothing to the history
    expect(push).toHaveBeenCalledTimes(1);

    act(() => setHashFinding('f2', 'replace'));
    expect(result.current).toBe('f2');
    expect(push).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenCalledTimes(1);

    act(() => clearHashFinding());
    expect(result.current).toBeNull();
    expect(window.location.href).toMatch(/\/r\/demo\?speed=2$/);
  });

  it('reads only finding ids, and leaves other hashes alone', () => {
    window.history.replaceState(null, '', '#main');
    const { result } = renderHook(() => useHashFinding());
    expect(result.current).toBeNull();
    act(() => clearHashFinding());
    expect(window.location.hash).toBe('#main');
    act(() => setHashFinding('"><script>', 'push'));
    expect(window.location.hash).toBe('#main');
  });
});

describe('resolveSelection', () => {
  const model = buildReviewModel({ events: richRun(), status: 'done', error: null });
  const only = (filters: Partial<FindingFilters>) => filterFindings(model, { ...NO_FILTERS, ...filters });

  it('takes the wanted finding when it is shown', () => {
    expect(resolveSelection(model, model.kept, 'f7', false)).toBe('f7');
  });

  it('falls back to the first row, for a finding that is hidden, dropped or unknown', () => {
    expect(resolveSelection(model, model.kept, null, false)).toBe('f1');
    expect(resolveSelection(model, only({ severity: new Set(['info']) }), 'f1', false)).toBe('f2');
    expect(resolveSelection(model, model.kept, 'f6', false)).toBe('f1');
    expect(resolveSelection(model, model.kept, 'f99', false)).toBe('f1');
    expect(resolveSelection(model, [], 'f1', false)).toBeNull();
  });

  it('follows a merged finding to the one it was merged into', () => {
    expect(resolveSelection(model, model.kept, 'f3', false)).toBe('f1');
  });

  it('stays on the first finding reported while a run goes on, whatever lands above it', () => {
    const events = richRun();
    const landed = (id: string) => events.find((event) => event.type === 'finding' && event.finding.id === id)!;
    const live = buildReviewModel({ events: [events[0], landed('f4'), landed('f1')], status: 'running', error: null });
    expect(live.kept.map((view) => view.finding.id)).toEqual(['f1', 'f4']);
    expect(resolveSelection(live, live.kept, null, true)).toBe('f4');
    expect(resolveSelection(live, live.kept, null, false)).toBe('f1');
  });
});
