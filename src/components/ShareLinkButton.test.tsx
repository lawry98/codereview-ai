// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';

import ShareLinkButton, { SHARE_LINK_MESSAGES } from '@/components/ShareLinkButton';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), info: vi.fn() } }));

const RECORDING_ID = 'demo-ts-sql-injection';

function stubClipboard(writeText: ((text: string) => Promise<void>) | null) {
  Object.defineProperty(window.navigator, 'clipboard', {
    configurable: true,
    value: writeText ? { writeText } : undefined,
  });
}

afterEach(() => {
  vi.clearAllMocks();
  Reflect.deleteProperty(window.navigator, 'clipboard');
});

describe('ShareLinkButton', () => {
  const expectedUrl = () => `${window.location.origin}/r/${RECORDING_ID}`;

  it('shows the absolute share URL in a read-only field', () => {
    render(<ShareLinkButton shareId={RECORDING_ID} />);
    const input = screen.getByLabelText('Share link');
    expect(input).toHaveValue(expectedUrl());
    expect(input).toHaveAttribute('readonly');
  });

  it('copies the share URL with the Clipboard API and confirms with a toast', async () => {
    const writeText = vi.fn(async () => undefined);
    stubClipboard(writeText);
    render(<ShareLinkButton shareId={RECORDING_ID} />);

    fireEvent.click(screen.getByRole('button', { name: /copy link/i }));

    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(writeText).toHaveBeenCalledWith(expectedUrl());
    expect(toast.success).toHaveBeenCalledWith(SHARE_LINK_MESSAGES.copied, { description: expectedUrl() });
    expect(toast.info).not.toHaveBeenCalled();
  });

  it('encodes the id into the path', async () => {
    const writeText = vi.fn(async () => undefined);
    stubClipboard(writeText);
    render(<ShareLinkButton shareId="AbCdEfGhIjKlMnOpQrSt_-" />);

    fireEvent.click(screen.getByRole('button', { name: /copy link/i }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/r/AbCdEfGhIjKlMnOpQrSt_-`));
  });

  it.each([
    ['the Clipboard API is missing', null],
    ['the browser refuses the write', async () => Promise.reject(new Error('NotAllowedError'))],
  ])('selects the link for a manual copy when %s', async (_case, writeText) => {
    stubClipboard(writeText);
    render(<ShareLinkButton shareId={RECORDING_ID} />);
    const input = screen.getByLabelText<HTMLInputElement>('Share link');

    fireEvent.click(screen.getByRole('button', { name: /copy link/i }));

    await waitFor(() => expect(toast.info).toHaveBeenCalledTimes(1));
    expect(toast.info).toHaveBeenCalledWith(SHARE_LINK_MESSAGES.manual, {
      description: SHARE_LINK_MESSAGES.manualHint,
    });
    expect(toast.success).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(expectedUrl().length);
  });
});
