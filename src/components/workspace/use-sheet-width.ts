'use client';

import type { CSSProperties } from 'react';

import { storedSetting, useStoredSetting } from '@/components/workspace/stored-setting';

export const MIN_SHEET_WIDTH = 320;
export const MAX_SHEET_WIDTH = 560;
/** `--sheet-w` in the tokens. */
export const DEFAULT_SHEET_WIDTH = 400;

export function clampSheetWidth(width: number): number {
  return Math.min(MAX_SHEET_WIDTH, Math.max(MIN_SHEET_WIDTH, Math.round(width)));
}

export const sheetWidthSetting = storedSetting('codereview:sheet-width', DEFAULT_SHEET_WIDTH, (text) => {
  const width = Number(text);
  return text.trim() !== '' && Number.isFinite(width) ? clampSheetWidth(width) : null;
});

/**
 * The width of the left sheet as this visitor set it. Spread `style` on the two-column grid: it sets `--sheet-w`, and
 * only when it differs from the token.
 */
export function useSheetWidth(): { width: number; style: CSSProperties | undefined } {
  const width = useStoredSetting(sheetWidthSetting);
  return {
    width,
    style: width === DEFAULT_SHEET_WIDTH ? undefined : ({ '--sheet-w': `${width}px` } as CSSProperties),
  };
}
