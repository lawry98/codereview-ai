// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEMO_EXAMPLES_MESSAGES } from '@/components/launch/load-demo-examples';
import { DEFAULT_EXAMPLE_SLUG, exampleLanguages, useDemoExamples } from '@/components/launch/use-demo-examples';
import { makeExample } from '@/test/example-fixture';
import { DEMO_EXAMPLES_ENDPOINT } from '@/lib/run-protocol';

const SQL = makeExample();
const GO = makeExample({ slug: 'go-path-traversal', title: 'Export download endpoint', languages: ['go'] });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useDemoExamples', () => {
  it('loads and validates the examples', async () => {
    const fetchMock = vi.fn(async () => Response.json({ examples: [SQL, GO] }));
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderHook(() => useDemoExamples());
    expect(result.current).toMatchObject({ examples: [], loading: true, error: null });

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current).toMatchObject({ examples: [SQL, GO], loading: false, error: null });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]).toEqual([
      DEMO_EXAMPLES_ENDPOINT,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    ]);
  });

  it('puts the example that is open at first on top, and keeps the order of the others', async () => {
    const slugs = ['go-path-traversal', 'js-jwt-decode', DEFAULT_EXAMPLE_SLUG, 'zz-last'];
    const reply = { examples: slugs.map((slug) => makeExample({ slug })) };
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(reply)));

    const { result } = renderHook(() => useDemoExamples());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.examples.map((example) => example.slug)).toEqual([
      DEFAULT_EXAMPLE_SLUG, 'go-path-traversal', 'js-jwt-decode', 'zz-last',
    ]);
  });

  it.each([
    [
      'a server error',
      async () => Response.json({ error: 'Server misconfigured' }, { status: 500 }),
      DEMO_EXAMPLES_MESSAGES.unavailable,
    ],
    ['a network failure', async () => Promise.reject(new TypeError('Failed to fetch')), DEMO_EXAMPLES_MESSAGES.network],
    ['a body that is not JSON', async () => new Response('<html>oops</html>'), DEMO_EXAMPLES_MESSAGES.invalid],
    // Summaries never carry file contents, diffs or evidence: an unexpected key fails validation.
    [
      'a body with a field that should not be there',
      async () => Response.json({ examples: [{ ...SQL, files: { 'src/routes/products.ts': 'export {}' } }] }),
      DEMO_EXAMPLES_MESSAGES.invalid,
    ],
  ])('reports %s', async (_label, reply, message) => {
    vi.stubGlobal('fetch', vi.fn(reply));

    const { result } = renderHook(() => useDemoExamples());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current).toMatchObject({ examples: [], error: message });
  });

  it('loads again on retry', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({}, { status: 500 }))
      .mockResolvedValueOnce(Response.json({ examples: [SQL] }));
    vi.stubGlobal('fetch', fetchMock);
    const { result } = renderHook(() => useDemoExamples());
    await waitFor(() => expect(result.current.error).not.toBeNull());

    act(() => result.current.retry());

    // The message stays, with the button beside it, until there is another answer.
    expect(result.current).toMatchObject({ loading: true, error: DEMO_EXAMPLES_MESSAGES.unavailable });
    await waitFor(() => expect(result.current.examples).toEqual([SQL]));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('aborts the request on unmount without updating state', async () => {
    let signal: AbortSignal | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
        signal = init?.signal ?? undefined;
        return new Promise<Response>(() => {});
      }),
    );

    const { result, unmount } = renderHook(() => useDemoExamples());
    expect(signal?.aborted).toBe(false);
    unmount();
    expect(signal?.aborted).toBe(true);
    expect(result.current.loading).toBe(true);
  });
});

describe('names in the list', () => {
  it('names every language of an example', () => {
    expect(exampleLanguages({ languages: ['typescript', 'go'] })).toBe('TypeScript, Go');
  });
});
