// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LazyToaster } from '@/components/ui/lazy-toaster';
import { notify } from '@/lib/notify';

afterEach(() => vi.unstubAllGlobals());

describe('notify', () => {
  it('brings the toaster with the first toast, and shows every one once', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    render(<LazyToaster />);
    expect(document.querySelector('[aria-live]')).toBeNull();

    const first = notify('info', '2 free runs left today');
    const second = notify('success', 'Code copied');
    // The region is there before the words are.
    await vi.waitFor(() => expect(document.querySelector('[aria-live="polite"]')).not.toBeNull());
    expect(screen.queryByText('2 free runs left today')).not.toBeInTheDocument();
    await Promise.all([first, second]);
    expect(await screen.findAllByText('2 free runs left today')).toHaveLength(1);
    expect(await screen.findAllByText('Code copied')).toHaveLength(1);

    await notify('error', 'Copying was blocked');
    expect(await screen.findByText('Copying was blocked')).toBeInTheDocument();
  });
});
