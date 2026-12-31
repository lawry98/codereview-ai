'use client';

import { useEffect, useEffectEvent } from 'react';

import { storedSetting, useStoredSetting } from '@/components/workspace/stored-setting';

/** Off means off for every single-character key, `?` included (WCAG 2.1.4). Arrows, Enter and Esc always work. */
export const shortcutsSetting = storedSetting('codereview:shortcuts', true, (text) =>
  text === 'true' ? true : text === 'false' ? false : null,
);

export function useShortcutsEnabled(): boolean {
  return useStoredSetting(shortcutsSetting);
}

export type ShortcutKey = 'j' | 'k' | 'c' | 'a' | '?';
/** Only where the review is the visitor's own. */
export type OwnerShortcutKey = 'r' | 'd';

/** Where a letter is text or belongs to a widget, not a command for the page. */
const TYPING =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"]';

/** Single-key commands for the whole page while `enabled`. */
export function useShortcuts(
  enabled: boolean,
  handlers: Record<ShortcutKey, () => void> & Partial<Record<OwnerShortcutKey, () => void>>,
): void {
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return;
    if (!Object.hasOwn(handlers, event.key)) return;
    const key = event.key as keyof typeof handlers;
    // Holding j or k walks the list; another key that is held must not repeat.
    if (event.repeat && key !== 'j' && key !== 'k') return;
    if (event.target instanceof Element && event.target.closest(TYPING) !== null) return;
    event.preventDefault();
    handlers[key]?.();
  });

  useEffect(() => {
    if (!enabled) return;
    const listener = (event: KeyboardEvent) => onKeyDown(event);
    document.addEventListener('keydown', listener);
    return () => document.removeEventListener('keydown', listener);
  }, [enabled]);
}
