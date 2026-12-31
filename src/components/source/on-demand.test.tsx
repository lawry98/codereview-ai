// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { onDemand } from '@/components/source/on-demand';

const Greeting = ({ name }: { name: string }) => <p>Hello {name}</p>;

afterEach(() => vi.restoreAllMocks());

describe('onDemand', () => {
  it('loads when it is shown for the first time, and keeps the room of a window meanwhile', async () => {
    const load = vi.fn(async () => ({ default: Greeting }));
    const { OnDemand } = onDemand(load, 'The greeting');
    expect(load).not.toHaveBeenCalled();
    const { container } = render(<OnDemand name="Ada" />);
    expect(container.firstElementChild).toHaveAttribute('aria-busy', 'true');
    expect(await screen.findByText('Hello Ada')).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('is there at once when it was loaded ahead', async () => {
    const { OnDemand, preload } = onDemand(async () => ({ default: Greeting }), 'The greeting');
    await preload();
    render(<OnDemand name="Ada" />);
    expect(screen.getByText('Hello Ada')).toBeInTheDocument();
  });

  it('says that it did not load, and tries again', async () => {
    const user = userEvent.setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const load = vi.fn(async () => ({ default: Greeting }));
    load.mockRejectedValueOnce(new Error('offline'));
    const { OnDemand } = onDemand(load, 'The greeting');
    render(<OnDemand name="Ada" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('The greeting could not be loaded.');
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await act(async () => {});
    expect(screen.getByText('Hello Ada')).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(2);
  });
});
