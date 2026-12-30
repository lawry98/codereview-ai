// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import Splitter from '@/components/workspace/Splitter';
import { useSheetWidth } from '@/components/workspace/use-sheet-width';

const KEY = 'codereview:sheet-width';

function Frame() {
  const { style } = useSheetWidth();
  return (
    <div data-testid="grid" style={style}>
      <aside id="sheet" />
      <Splitter controls="sheet" />
    </div>
  );
}

const handle = () => screen.getByRole('separator', { name: 'Resize the findings list' });
const now = () => Number(handle().getAttribute('aria-valuenow'));
const gridWidth = () => screen.getByTestId('grid').style.getPropertyValue('--sheet-w');

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('Splitter', () => {
  it('says what it is, and starts at the default width without storing anything', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    render(<Frame />);
    expect(handle()).toHaveAttribute('aria-orientation', 'vertical');
    expect(handle()).toHaveAttribute('aria-controls', 'sheet');
    expect(handle()).toHaveAttribute('aria-valuemin', '320');
    expect(handle()).toHaveAttribute('aria-valuemax', '560');
    expect(now()).toBe(400);
    expect(gridWidth()).toBe('');
    expect(setItem).not.toHaveBeenCalled();
  });

  it('moves by 16px with the arrows, to the ends with Home and End, and back with a double click', async () => {
    const user = userEvent.setup();
    render(<Frame />);
    await user.tab();
    expect(handle()).toHaveFocus();
    await user.keyboard('{ArrowRight}{ArrowRight}');
    expect(now()).toBe(432);
    expect(gridWidth()).toBe('432px');
    expect(localStorage.getItem(KEY)).toBe('432');
    await user.keyboard('{ArrowLeft}');
    expect(now()).toBe(416);
    await user.keyboard('{End}{ArrowRight}');
    expect(now()).toBe(560);
    await user.keyboard('{Home}{ArrowLeft}');
    expect(now()).toBe(320);
    await user.dblClick(handle());
    expect(now()).toBe(400);
  });

  it('goes to the next of three widths with a press, for whoever cannot drag', () => {
    render(<Frame />);
    const drag = (from: number, ...to: number[]) => {
      fireEvent.pointerDown(handle(), { button: 0, clientX: from, pointerId: 1 });
      for (const clientX of to) fireEvent.pointerMove(handle(), { clientX, pointerId: 1 });
      fireEvent.pointerUp(handle(), { clientX: to.at(-1) ?? from, pointerId: 1 });
    };
    drag(400);
    expect(now()).toBe(560);
    drag(560);
    expect(now()).toBe(320);
    // A hand that shakes is still a press.
    drag(320, 322);
    expect(now()).toBe(400);
    // A drag is not, also when it ends where it began.
    drag(400, 450);
    expect(now()).toBe(450);
    drag(450, 480, 450);
    expect(now()).toBe(450);
    drag(450);
    expect(now()).toBe(560);
  });

  it('stays as it is when somebody pulls down on it: that was meant for the scroll bar beside it', () => {
    render(<Frame />);
    fireEvent.pointerDown(handle(), { button: 0, pointerId: 1, clientX: 397, clientY: 300 });
    fireEvent.pointerMove(handle(), { pointerId: 1, clientX: 397, clientY: 420 });
    fireEvent.pointerUp(handle(), { pointerId: 1, clientX: 397, clientY: 420 });
    expect(now()).toBe(400);
  });

  it('follows the pointer within its limits, and stores the width only on release', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    render(<Frame />);
    fireEvent.pointerDown(handle(), { button: 0, pointerId: 1, clientX: 400 });
    fireEvent.pointerMove(handle(), { pointerId: 1, clientX: 450 });
    expect(gridWidth()).toBe('450px');
    fireEvent.pointerMove(handle(), { pointerId: 1, clientX: 900 });
    expect(gridWidth()).toBe('560px');
    expect(setItem).not.toHaveBeenCalled();
    fireEvent.pointerMove(handle(), { pointerId: 1, clientX: 480 });
    fireEvent.pointerUp(handle(), { pointerId: 1 });
    fireEvent.lostPointerCapture(handle(), { pointerId: 1 });
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(now()).toBe(480);
    fireEvent.pointerMove(handle(), { pointerId: 1, clientX: 500 }); // no longer held
    expect(gridWidth()).toBe('480px');
  });

  it('starts at the stored width, and ignores a stored value it cannot use', () => {
    localStorage.setItem(KEY, '512');
    const { unmount } = render(<Frame />);
    expect(now()).toBe(512);
    unmount();
    localStorage.setItem(KEY, 'wide');
    render(<Frame />);
    expect(now()).toBe(400);
  });

  it('still works where the browser refuses storage', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    const user = userEvent.setup();
    render(<Frame />);
    await user.tab();
    await user.keyboard('{ArrowRight}');
    expect(now()).toBe(416);
    // Storage works again: the next change is stored and wins over the one kept in memory.
    vi.restoreAllMocks();
    await user.keyboard('{ArrowLeft}');
    expect(now()).toBe(400);
    expect(localStorage.getItem(KEY)).toBe('400');
  });
});
