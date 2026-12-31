// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import ServerLine from '@/components/launch/ServerLine';
import { forgetServerInfo, HEALTH_ENDPOINT } from '@/components/launch/use-server-info';

/** What `/api/health` answers for a server with a key; the page reads three of its fields. */
const REAL = {
  status: 'ok',
  provider: 'anthropic',
  model: 'claude-opus-5-5',
  simulated: false,
  store: 'upstash',
  sandbox: { available: false, kind: null },
};
const MOCK = { ...REAL, provider: 'mock', model: 'mock-1', simulated: true };
const DEGRADED = {
  status: 'degraded',
  provider: null,
  model: null,
  simulated: null,
  store: null,
  sandbox: null,
  error: 'AI_PROVIDER=anthropic needs ANTHROPIC_API_KEY.',
};

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  forgetServerInfo();
});

/** Renders the line and waits for what it says. */
async function show(reply: Response | Error, byokActive = false) {
  if (reply instanceof Error) fetchMock.mockRejectedValue(reply);
  else fetchMock.mockResolvedValue(reply);
  const view = render(<ServerLine byokActive={byokActive} />);
  const line = view.container.querySelector('p')!;
  expect(line).toBeEmptyDOMElement();
  await idle();
  return { ...view, line };
}

/** Lets the page become idle, the line load and the answer arrive. */
async function idle() {
  await act(async () => vi.runAllTimersAsync());
  await act(() => vi.dynamicImportSettled());
  await act(async () => {});
}

describe('What this server runs', () => {
  it('says that results are simulated, unless the visitor has a key of their own', async () => {
    const { line, rerender } = await show(Response.json(MOCK));
    expect(line).toHaveTextContent('Without your own key, results here are simulated.');
    rerender(<ServerLine byokActive />);
    expect(line).toBeEmptyDOMElement();
  });

  it.each([
    [{ available: false, kind: null }, 'This server runs claude-opus-5-5, no sandbox.'],
    // The check has not finished, or the answer is one this page does not know: not a word about it.
    [{ available: null, kind: null }, 'This server runs claude-opus-5-5.'],
    [{ available: true, kind: 'moon' }, 'This server runs claude-opus-5-5.'],
    [undefined, 'This server runs claude-opus-5-5.'],
    [{ available: true, kind: 'docker' }, 'This server runs claude-opus-5-5 and a Docker sandbox.'],
    [{ available: true, kind: 'vercel' }, 'This server runs claude-opus-5-5 and a Vercel sandbox.'],
  ])('names the model and the sandbox %o', async (sandbox, text) => {
    const { line } = await show(Response.json({ ...REAL, sandbox }));
    expect(line.textContent).toBe(text);
    expect(screen.getByText('claude-opus-5-5').tagName).toBe('CODE');
  });

  it.each([
    ['a server that is not set up right', () => Response.json(DEGRADED)],
    ['an error', () => Response.json({ error: 'Not found' }, { status: 404 })],
    ['no connection', () => new TypeError('network error')],
    ['a page instead of an answer', () => new Response('<!doctype html>')],
    ['an answer of another shape', () => Response.json({ ...REAL, model: 5 })],
  ])('stays empty for %s', async (_what, reply) => {
    const { line, container } = await show(reply());
    expect(line).toBeEmptyDOMElement();
    expect(container).not.toHaveTextContent('ANTHROPIC_API_KEY');
  });

  describe('with a name that is too long for the line', () => {
    const NAME = 'claude-haiku-4-5-20251001';
    /** Tells the observers how wide the name is, and how much of it there is room for. */
    let measure: (needs: number, has: number) => void;

    beforeEach(() => {
      const observers = new Map<Element, () => void>();
      measure = (needs, has) => {
        for (const [element, notify] of observers) {
          Object.defineProperties(element, {
            scrollWidth: { configurable: true, value: needs },
            clientWidth: { configurable: true, value: has },
          });
          notify();
        }
      };
      vi.stubGlobal(
        'ResizeObserver',
        class {
          private readonly seen: Element[] = [];
          constructor(private readonly notify: () => void) {}
          observe(element: Element) {
            this.seen.push(element);
            observers.set(element, this.notify);
          }
          disconnect() {
            for (const element of this.seen) observers.delete(element);
          }
        },
      );
    });
    const name = () => screen.getAllByText(NAME).find((element) => element.tagName === 'CODE')!;
    const cutTo = (needs: number, has: number) => act(() => measure(needs, has));

    it('keeps the whole sentence in the page, and shows the name on focus', async () => {
      const { line } = await show(Response.json({ ...REAL, model: NAME, sandbox: { available: true, kind: 'vercel' } }));
      cutTo(187, 123);
      expect(line.textContent).toBe(`This server runs ${NAME} and a Vercel sandbox.`);
      expect(name()).toHaveAttribute('tabindex', '0');

      act(() => name().focus());
      expect(screen.getByRole('tooltip')).toHaveTextContent(NAME);
    });

    it('is no stop for the Tab key where all of it is on screen', async () => {
      await show(Response.json({ ...REAL, model: NAME }));
      expect(name()).not.toHaveAttribute('tabindex');
      cutTo(187, 123);
      expect(name()).toHaveAttribute('tabindex', '0');
      cutTo(187, 187);
      expect(name()).not.toHaveAttribute('tabindex');
    });
  });

  it('asks once per page load, and has the answer at once the next time', async () => {
    const { unmount } = await show(Response.json(REAL));
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(HEALTH_ENDPOINT, expect.anything());
    unmount();
    render(<ServerLine byokActive={false} />);
    expect(screen.getByText(/^This server runs/)).toBeInTheDocument();
    await idle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('asks nothing for a page that was left before it was idle', async () => {
    // As after a reload: the line has not been loaded either.
    vi.resetModules();
    const { default: Fresh } = await import('@/components/launch/ServerLine');
    fetchMock.mockResolvedValue(Response.json(REAL));
    render(<Fresh byokActive={false} />).unmount();
    await idle();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
