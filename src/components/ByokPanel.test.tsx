// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import ByokPanel from '@/components/ByokPanel';
import type { Byok } from '@/core/byok';

// Test-only value in the shape of a key; never a real credential.
const KEY = 'sk-ant-test-0123456789abcdefghijklmnop';
const OPENAI_KEY = 'sk-test-abcdefghijklmnopqrstuvwxyz0123';

/** A parent that owns the applied key in React state, as the home page does. */
function Harness({ onChange }: { onChange?: (value: Byok | null) => void }) {
  const [value, setValue] = useState<Byok | null>(null);
  return (
    <ByokPanel
      value={value}
      onChange={(next) => {
        onChange?.(next);
        setValue(next);
      }}
    />
  );
}

async function expand(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Use your own API key' }));
  return screen.getByLabelText('API key') as HTMLInputElement;
}

let storageSetItem: MockInstance<Storage['setItem']>;
let consoleSpies: MockInstance[];

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  // jsdom has neither, and the menu of the provider calls both.
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = vi.fn();
  storageSetItem = vi.spyOn(Storage.prototype, 'setItem');
  consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
    vi.spyOn(console, method).mockImplementation(() => {}),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Nothing about the key may persist or leak outside React state. */
function expectKeyNowhere(key: string) {
  expect(storageSetItem).not.toHaveBeenCalled();
  expect(localStorage.length).toBe(0);
  expect(sessionStorage.length).toBe(0);
  expect(document.cookie).toBe('');
  expect(window.location.href).not.toContain(key);
  for (const spy of consoleSpies) {
    expect(JSON.stringify(spy.mock.calls)).not.toContain(key);
  }
}

describe('ByokPanel', () => {
  it('starts collapsed and expands to a password field with autocomplete and spellcheck off', async () => {
    const user = userEvent.setup();
    render(<ByokPanel value={null} onChange={() => {}} />);

    const toggle = screen.getByRole('button', { name: 'Use your own API key' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByLabelText('API key')).not.toBeInTheDocument();

    const input = await expand(user);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(input).toHaveAttribute('type', 'password');
    expect(input).toHaveAttribute('autocomplete', 'off');
    expect(input).toHaveAttribute('spellcheck', 'false');
    expect(input).not.toHaveAttribute('name');
    expect(input.closest('form')).toBeNull();
    const provider = screen.getByRole('combobox', { name: 'Provider' });
    expect(provider).toHaveTextContent('Anthropic');
    await user.click(provider);
    expect(screen.getByRole('option', { name: 'Anthropic' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('option', { name: 'OpenAI' })).toBeInTheDocument();
  });

  it.each([
    ['an empty key', '', 'Enter your API key.'],
    ['a key shorter than 20 characters', 'sk-ant-short', 'An API key has at least 20 characters.'],
    ['a key with whitespace inside', 'sk-ant-test 0123456789abcdef', 'An API key has only plain letters, digits and signs, without spaces.'],
  ])('rejects %s with an inline error that never echoes the key', async (_label, typed, reason) => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<ByokPanel value={null} onChange={onChange} />);
    const input = await expand(user);

    if (typed) await user.type(input, typed);
    await user.click(screen.getByRole('button', { name: 'Use key' }));

    const alert = screen.getByRole('alert');
    // One sentence, and only that.
    expect(alert.textContent).toBe(reason);
    if (typed) {
      expect(alert.textContent).not.toContain(typed);
      expect(alert.textContent).not.toContain(typed.trim().slice(0, 10));
    }
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveFocus();
    expect(input).toHaveAccessibleDescription(expect.stringContaining(reason));
    expect(onChange).not.toHaveBeenCalled();

    // Editing the key clears the message.
    await user.type(input, 'x');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expectKeyNowhere(typed || KEY);
  });

  it('applies a valid key (trimmed), shows the active state without the key, and forgets it', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const input = await expand(user);

    await user.type(input, `  ${KEY}  `);
    await user.click(screen.getByRole('button', { name: 'Use key' }));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({ provider: 'anthropic', apiKey: KEY });
    expect(screen.getByRole('status')).toHaveTextContent(
      "Using your Anthropic key. It is kept only while this page is open and is never saved.",
    );
    // The field and its button are gone, so focus moves to what replaced them, and back again.
    expect(screen.getByRole('button', { name: 'Forget key' })).toHaveFocus();

    // The key is gone from the DOM: no input holds it and no text or attribute renders it.
    expect(screen.queryByLabelText('API key')).not.toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain(KEY);
    for (const element of Array.from(document.querySelectorAll('input'))) {
      expect(element.value).not.toContain(KEY);
    }
    expectKeyNowhere(KEY);

    await user.click(screen.getByRole('button', { name: 'Forget key' }));
    expect(onChange).toHaveBeenLastCalledWith(null);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    const toggle = screen.getByRole('button', { name: 'Use your own API key' });
    expect(toggle).toHaveFocus();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');

    // A fresh form starts empty: the forgotten key is not restored anywhere.
    expect((await expand(user)).value).toBe('');
    expect(document.body.innerHTML).not.toContain(KEY);
    expectKeyNowhere(KEY);
  });

  it('switches provider and applies on Enter', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const input = await expand(user);

    await user.click(screen.getByRole('combobox', { name: 'Provider' }));
    await user.click(screen.getByRole('option', { name: 'OpenAI' }));
    expect(input).toHaveAttribute('placeholder', 'sk-…');
    await user.type(input, `${OPENAI_KEY}{Enter}`);

    expect(onChange).toHaveBeenCalledWith({ provider: 'openai', apiKey: OPENAI_KEY });
    expect(screen.getByRole('status')).toHaveTextContent('Using your OpenAI key.');
    expect(document.body.innerHTML).not.toContain(OPENAI_KEY);
    expectKeyNowhere(OPENAI_KEY);
  });

  it('opens at its key field each time a review needs a key, and leaves the focus alone otherwise', async () => {
    const user = userEvent.setup();
    const panel = (openRequest: object | null) => (
      <>
        <button type="button">Elsewhere</button>
        <ByokPanel value={null} onChange={() => {}} openRequest={openRequest} />
      </>
    );
    const { rerender } = render(panel(null));
    await user.click(screen.getByRole('button', { name: 'Elsewhere' }));
    expect(screen.queryByLabelText('API key')).not.toBeInTheDocument();

    const first = {};
    rerender(panel(first));
    expect(screen.getByLabelText('API key')).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Elsewhere' }));
    rerender(panel(first));
    expect(screen.getByRole('button', { name: 'Elsewhere' })).toHaveFocus();

    // Closed by hand, and asked for again.
    await user.click(screen.getByRole('button', { name: 'Use your own API key' }));
    expect(screen.queryByLabelText('API key')).not.toBeInTheDocument();
    rerender(panel({}));
    expect(screen.getByLabelText('API key')).toHaveFocus();
  });

  it('drops an unapplied draft when collapsed', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<ByokPanel value={null} onChange={onChange} />);
    const input = await expand(user);
    await user.type(input, KEY);

    await user.click(screen.getByRole('button', { name: 'Use your own API key' }));
    expect(screen.queryByLabelText('API key')).not.toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain(KEY);

    const reopened = await expand(user);
    expect(reopened.value).toBe('');
    expect(onChange).not.toHaveBeenCalled();
    expectKeyNowhere(KEY);
  });

  it('renders an applied value from the parent without exposing it', () => {
    render(<ByokPanel value={{ provider: 'openai', apiKey: OPENAI_KEY }} onChange={() => {}} />);
    expect(screen.getByRole('status')).toHaveTextContent('Using your OpenAI key.');
    expect(screen.queryByLabelText('API key')).not.toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain(OPENAI_KEY);
  });

  it('disables its controls when disabled', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { rerender } = render(<ByokPanel value={null} onChange={onChange} disabled />);
    const input = await expand(user);
    expect(input).toBeDisabled();
    expect(screen.getByLabelText('Provider')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Use key' })).toBeDisabled();

    rerender(<ByokPanel value={{ provider: 'anthropic', apiKey: KEY }} onChange={onChange} disabled />);
    expect(screen.getByRole('button', { name: 'Forget key' })).toBeDisabled();
    expect(onChange).not.toHaveBeenCalled();
  });
});
