// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react';
import { hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import NotFound, { metadata } from '@/app/not-found';
import ReviewNotFound from '@/app/r/[id]/not-found';
import { getRun, type KeyValueStore } from '@/core';

afterEach(() => {
  window.history.replaceState(null, '', '/');
});

describe('not found pages', () => {
  it('says that an address leads nowhere, shows it, and offers the way on', () => {
    window.history.replaceState(null, '', '/evalz');
    render(<NotFound />);
    expect(metadata.title).toBe('Page not found');
    expect(screen.getByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByText('/evalz')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Start a review' })).toHaveAttribute('href', '/');
  });

  it('explains a missing review: mistyped or expired, and what to do about it', async () => {
    window.history.replaceState(null, '', '/r/AbCdEfGhIjKlMnOpQrStUv');
    render(<ReviewNotFound />);
    expect(screen.getByRole('heading', { level: 1, name: 'This review is not available' })).toBeInTheDocument();
    expect(screen.getByText(/The link may be mistyped, or it has expired/)).toBeInTheDocument();
    expect(screen.getByText(/ask them to run the review again and send a new one/)).toBeInTheDocument();
    expect(screen.getByText('/r/AbCdEfGhIjKlMnOpQrStUv')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Start a review' })).toHaveAttribute('href', '/');

    // The example it offers must exist, or it would lead back here.
    const example = screen.getByRole('link', { name: 'Open an example review' }).getAttribute('href')!;
    const id = decodeURIComponent(example.replace('/r/', ''));
    await expect(getRun(id, { store: {} as KeyValueStore })).resolves.not.toBeNull();
  });

  it('hydrates without a mismatch, although the server does not know the address', () => {
    window.history.replaceState(null, '', '/<b>nope</b>');
    const html = renderToString(<NotFound />);
    expect(html).toContain('Page not found');
    expect(html).not.toContain('nope');
    const container = document.createElement('div');
    container.innerHTML = html;
    document.body.append(container);
    const onRecoverableError = vi.fn();
    let root: Root | undefined;
    act(() => {
      root = hydrateRoot(container, <NotFound />, { onRecoverableError });
    });
    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(container).toHaveTextContent('nope');
    expect(container.querySelector('b')).toBeNull();
    act(() => root?.unmount());
    container.remove();
  });
});
