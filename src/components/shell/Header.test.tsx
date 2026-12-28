// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import FooterNote from '@/components/shell/FooterNote';
import Header from '@/components/shell/Header';

const { pathname } = vi.hoisted(() => ({ pathname: { current: '/' as string | null } }));
vi.mock('next/navigation', () => ({ usePathname: () => pathname.current }));

afterEach(() => {
  pathname.current = '/';
});

describe('Header', () => {
  it('links to /evals, home and the repository', () => {
    render(<Header />);
    expect(screen.getByRole('link', { name: 'Evals' })).toHaveAttribute('href', '/evals');
    expect(screen.getByRole('link', { name: 'CodeReview AI' })).toHaveAttribute('href', '/');
    const repository = screen.getByRole('link', { name: 'GitHub' });
    expect(repository).toHaveAttribute('href', 'https://github.com/lawry98/codereview-ai');
    expect(repository).toHaveAttribute('rel', 'noopener noreferrer');
    expect(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('button', { name: 'Theme' })).toBeInTheDocument();
  });

  it('marks Evals as the current page only there', () => {
    const { unmount } = render(<Header />);
    expect(screen.getByRole('link', { name: 'Evals' })).not.toHaveAttribute('aria-current');
    unmount();
    pathname.current = '/evals';
    render(<Header />);
    expect(screen.getByRole('link', { name: 'Evals' })).toHaveAttribute('aria-current', 'page');
  });
});

describe('FooterNote', () => {
  it('warns that reviews are AI-generated and credits Claude', () => {
    render(<FooterNote />);
    expect(screen.getByText(/Reviews are AI-generated\. Always verify suggestions before applying them\./)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Claude' })).toHaveAttribute('href', 'https://www.anthropic.com/claude');
  });
});
