// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CopyStatusRegion } from '@/components/ui/copied';
import CopyLink, { shareUrl } from '@/components/workspace/CopyLink';

afterEach(() => vi.restoreAllMocks());

const LINK = 'http://localhost:3000/r/demo-ts-sql-injection';

describe('CopyLink', () => {
  it('builds the address of the share page, whatever the id holds', () => {
    expect(shareUrl('Ab_9-x', 'https://example.com')).toBe('https://example.com/r/Ab_9-x');
    expect(shareUrl('a/b?c', 'https://example.com')).toBe('https://example.com/r/a%2Fb%3Fc');
  });

  it('copies the full link and confirms it on the button, once', async () => {
    const user = userEvent.setup();
    const success = vi.spyOn(toast, 'success').mockReturnValue('id');
    render(
      <>
        <CopyLink shareId="demo-ts-sql-injection" />
        <CopyStatusRegion />
      </>,
    );
    await user.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(await navigator.clipboard.readText()).toBe(LINK);
    expect(screen.getByRole('button', { name: /Copied/ })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Link copied');
    expect(success).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it.each([
    ['refuses to copy', () => void vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'))],
    // As on a page served over plain HTTP.
    ['has no clipboard', () => void vi.spyOn(navigator, 'clipboard', 'get').mockReturnValue(undefined as never)],
  ])('shows the link, selected, when the browser %s, and gives focus back', async (_what, block) => {
    const user = userEvent.setup();
    block();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const success = vi.spyOn(toast, 'success').mockReturnValue('id');
    render(<CopyLink shareId="demo-ts-sql-injection" />);
    await user.click(screen.getByRole('button', { name: 'Copy link' }));

    expect(await screen.findByRole('dialog', { name: 'Copy this link' })).toBeInTheDocument();
    const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'Link to this review' });
    expect(field).toHaveValue(LINK);
    expect(field).toHaveAttribute('readonly');
    await waitFor(() => expect(field).toHaveFocus());
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, LINK.length]);
    expect(success).not.toHaveBeenCalled();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Copy link' })).toHaveFocus());
  });
});
