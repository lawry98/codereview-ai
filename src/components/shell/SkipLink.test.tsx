// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';

import SkipLink from '@/components/shell/SkipLink';

afterEach(() => window.history.replaceState(null, '', '/'));

describe('SkipLink', () => {
  it('moves the focus to the content and leaves the finding in the address', async () => {
    window.history.replaceState(null, '', '/r/demo#f5');
    const user = userEvent.setup();
    render(
      <>
        <SkipLink />
        <main id="main" tabIndex={-1}>
          <button type="button">First</button>
        </main>
      </>,
    );
    await user.tab();
    expect(screen.getByRole('link', { name: 'Skip to content' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('main')).toHaveFocus();
    expect(window.location.hash).toBe('#f5');
    await user.tab();
    expect(screen.getByRole('button', { name: 'First' })).toHaveFocus();
  });
});
