// @vitest-environment jsdom
import { act, render, screen, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Toaster } from '@/components/ui/sonner';

afterEach(() => vi.unstubAllGlobals());

describe('Toaster', () => {
  it('shows toasts that are no tab stops, because there is nothing to press in them', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    render(<Toaster />);
    act(() => void toast.info('2 free runs left today'));
    const message = await screen.findByText('2 free runs left today');
    await waitFor(() => expect(message.closest('[data-sonner-toast]')).toHaveAttribute('tabindex', '-1'));
  });
});
