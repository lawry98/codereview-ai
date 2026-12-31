// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import ThemeMenu from '@/components/shell/ThemeMenu';
import ThemeProvider from '@/components/ThemeProvider';

/** jsdom has no `matchMedia`: a system preference that tests can change. */
let systemDark = false;
const listeners = new Set<(event: { matches: boolean }) => void>();
function setSystem(dark: boolean) {
  systemDark = dark;
  act(() => listeners.forEach((listener) => listener({ matches: dark })));
}

beforeEach(() => {
  systemDark = false;
  listeners.clear();
  vi.stubGlobal('matchMedia', (query: string) => ({
    media: query,
    get matches() {
      return systemDark;
    },
    addListener: (listener: (event: { matches: boolean }) => void) => listeners.add(listener),
    removeListener: (listener: (event: { matches: boolean }) => void) => listeners.delete(listener),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  document.documentElement.className = '';
  document.documentElement.removeAttribute('style');
});

const app = (
  <ThemeProvider>
    <ThemeMenu />
  </ThemeProvider>
);
const isDark = () => document.documentElement.classList.contains('dark');

async function openMenu(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Theme' }));
  return screen.findByRole('menu');
}

describe('ThemeMenu', () => {
  it('follows the system until the visitor picks a theme, and stores nothing until then', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    render(app);
    expect(isDark()).toBe(false);
    setSystem(true);
    expect(isDark()).toBe(true);
    setSystem(false);
    expect(isDark()).toBe(false);
    expect(setItem).not.toHaveBeenCalled();
  });

  it('offers System, Light and Dark, with the current one checked', async () => {
    const user = userEvent.setup();
    render(app);
    const menu = await openMenu(user);
    const items = within(menu).getAllByRole('menuitemradio');
    expect(items.map((item) => item.textContent)).toEqual(['System', 'Light', 'Dark']);
    expect(items.map((item) => item.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
  });

  it('applies and remembers a choice, over the system preference', async () => {
    const user = userEvent.setup();
    render(app);
    await user.click(within(await openMenu(user)).getByRole('menuitemradio', { name: 'Dark' }));
    expect(isDark()).toBe(true);
    expect(localStorage.getItem('theme')).toBe('dark');
    setSystem(true);
    setSystem(false);
    expect(isDark()).toBe(true);

    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    await user.click(within(await openMenu(user)).getByRole('menuitemradio', { name: 'System' }));
    expect(isDark()).toBe(false);
  });

  it('works from the keyboard and gives focus back to its button', async () => {
    const user = userEvent.setup();
    render(app);
    await user.tab();
    const button = screen.getByRole('button', { name: 'Theme' });
    expect(button).toHaveFocus();
    await user.keyboard('{Enter}');
    const menu = await screen.findByRole('menu');
    await waitFor(() => expect(within(menu).getByRole('menuitemradio', { name: 'System' })).toHaveFocus());
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}');
    expect(isDark()).toBe(true);
    await waitFor(() => expect(button).toHaveFocus());
  });

  it('hydrates without a mismatch, whatever theme is stored', async () => {
    const html = renderToString(app);
    localStorage.setItem('theme', 'dark');
    const container = document.body.appendChild(document.createElement('div'));
    container.innerHTML = html;
    const onRecoverableError = vi.fn();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const root = await act(async () => hydrateRoot(container, app, { onRecoverableError }));
    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
    expect(isDark()).toBe(true);
    act(() => root.unmount());
    container.remove();
  });
});
