'use client';

import { useRef } from 'react';

import {
  clampSheetWidth,
  DEFAULT_SHEET_WIDTH,
  MAX_SHEET_WIDTH,
  MIN_SHEET_WIDTH,
  sheetWidthSetting,
  useSheetWidth,
} from '@/components/workspace/use-sheet-width';
import { cn } from '@/lib/utils';

const STEP = 16;
/** Where a press without a drag goes, one after the other. */
const STOPS = [MIN_SHEET_WIDTH, DEFAULT_SHEET_WIDTH, MAX_SHEET_WIDTH];

/**
 * The boundary between the sheet and the source, on wide screens. Put it between the two, in a grid whose columns are
 * `var(--sheet-w) 0 minmax(0, 1fr)` and which spreads `useSheetWidth().style`. It draws nothing at rest: the sheet's
 * own edge is the line. A drag only changes that grid's `--sheet-w`, so nothing renders until the width is stored, on
 * release or on a key. A press without a drag goes to the next of three widths, for whoever cannot drag.
 *
 * Rows and files begin right beside the line, so along them there is little room for it. Only the bar on top of the pane
 * is free at its start: there it can be held on 24px. In a short window that bar scrolls away, and the line with it.
 */
export default function Splitter({
  controls,
  label = 'Resize the findings list',
}: {
  /** The id of the sheet it resizes. */
  controls: string;
  label?: string;
}) {
  const { width } = useSheetWidth();
  const drag = useRef<{ x: number; y: number; from: number; width: number; moved: boolean } | null>(null);

  const finish = () => {
    const ended = drag.current;
    drag.current = null;
    if (ended !== null && ended.width !== ended.from) sheetWidthSetting.set(ended.width);
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const widths: Partial<Record<string, number>> = {
      ArrowLeft: width - STEP,
      ArrowRight: width + STEP,
      Home: MIN_SHEET_WIDTH,
      End: MAX_SHEET_WIDTH,
    };
    const next = widths[event.key];
    if (next === undefined) return;
    event.preventDefault();
    sheetWidthSetting.set(clampSheetWidth(next));
  };

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={label}
      aria-controls={controls}
      aria-valuemin={MIN_SHEET_WIDTH}
      aria-valuemax={MAX_SHEET_WIDTH}
      aria-valuenow={width}
      aria-valuetext={`${width} pixels`}
      onKeyDown={onKeyDown}
      onDoubleClick={() => sheetWidthSetting.set(DEFAULT_SHEET_WIDTH)}
      // Without this the browser takes the gesture for a text selection or a drag of what is below, and cancels it.
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture?.(event.pointerId);
        drag.current = { x: event.clientX, y: event.clientY, from: width, width, moved: false };
      }}
      onPointerMove={(event) => {
        const current = drag.current;
        if (current === null) return;
        // A hand that shakes a little has not dragged anything. Up or down is no press either: it is meant for the scroll
        // bar of the sheet, which can lie half under this.
        if (Math.hypot(event.clientX - current.x, event.clientY - current.y) > 3) current.moved = true;
        if (!current.moved) return;
        const next = clampSheetWidth(current.from + event.clientX - current.x);
        if (next === current.width) return;
        current.width = next;
        event.currentTarget.parentElement?.style.setProperty('--sheet-w', `${next}px`);
      }}
      onPointerUp={() => {
        const pressed = drag.current?.moved === false;
        finish();
        if (pressed) sheetWidthSetting.set(STOPS.find((stop) => stop > width) ?? STOPS[0]);
      }}
      onLostPointerCapture={finish}
      className={cn(
        'stays-in-view sticky top-(--header-h) z-[calc(var(--z-sticky)+1)] -ml-[5px] h-[calc(100dvh-var(--header-h))] w-[9px] cursor-col-resize touch-none outline-none select-none max-lg:hidden',
        'before:absolute before:top-0 before:left-0 before:h-(--panebar-h) before:w-6',
        'short:relative short:top-auto short:h-auto short:self-stretch',
        // Wide enough for a finger, with the line in the same place.
        'pointer-coarse:-ml-[13px] pointer-coarse:w-6',
        'after:absolute after:inset-y-0 after:left-[3px] after:w-0.5 pointer-coarse:after:left-[11px]',
        'after:transition-colors after:duration-(--dur-1) hover:after:bg-border-strong focus-visible:after:bg-ring active:after:bg-ring',
        // Forced colours take the background of the line away, and with it the only sign of focus.
        'forced-colors:after:[forced-color-adjust:none] forced-colors:hover:after:bg-[ButtonText] forced-colors:focus-visible:after:bg-[Highlight] forced-colors:active:after:bg-[Highlight]',
      )}
    />
  );
}
