// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetDemoSources, useDemoSource } from '@/components/source/use-demo-source';
import type { DemoSourceBody } from '@/lib/demo-source';

const body = (slug: string): DemoSourceBody => ({ slug, pr: { title: `Title of ${slug}`, description: '' }, files: [] });
const reply = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const fetchMock = vi.fn<(url: string) => Promise<Response>>();

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockImplementation(async (url) => reply(body(url.split('/').at(-1)!)));
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  resetDemoSources();
  fetchMock.mockReset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const setup = (slug: string | null) => renderHook((props: { slug: string | null }) => useDemoSource(props.slug), { initialProps: { slug } });

describe('useDemoSource', () => {
  it('loads nothing without a slug', () => {
    expect(setup(null).result.current).toMatchObject({ body: null, status: 'idle' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('loads an example once and has it at once when it is selected again', async () => {
    const { result, rerender } = setup('one');
    expect(result.current).toMatchObject({ body: null, status: 'loading' });
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.body?.pr.title).toBe('Title of one');
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith('/api/demo/examples/one');

    rerender({ slug: 'two' });
    expect(result.current).toMatchObject({ body: null, status: 'loading' });
    await waitFor(() => expect(result.current.body?.slug).toBe('two'));
    rerender({ slug: 'one' });
    expect(result.current).toMatchObject({ body: { slug: 'one' }, status: 'ready' });
    expect(setup('one').result.current.status).toBe('ready');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('shows the example that is selected now, whichever answer comes first', async () => {
    let answerSlow: (response: Response) => void = () => {};
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => (answerSlow = resolve)));
    const { result, rerender } = setup('slow');
    rerender({ slug: 'fast' });
    await waitFor(() => expect(result.current.body?.slug).toBe('fast'));
    await act(async () => answerSlow(reply(body('slow'))));
    expect(result.current.body?.slug).toBe('fast');
  });

  it.each([
    ['a failed request', async () => reply({ error: 'x' }, 500)],
    ['no connection', async () => Promise.reject(new TypeError('Failed to fetch'))],
    // The schema is strict: a body with an answer key in it is refused.
    ['an unexpected body', async () => reply({ ...body('one'), answerKey: [] })],
  ])('reports %s and loads again on retry', async (_name, answer) => {
    fetchMock.mockImplementationOnce(answer);
    const { result } = setup('one');
    await waitFor(() => expect(result.current).toMatchObject({ body: null, status: 'error' }));
    act(() => result.current.retry());
    expect(result.current.status).toBe('loading');
    await waitFor(() => expect(result.current.status).toBe('ready'));
    act(() => result.current.retry());
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
