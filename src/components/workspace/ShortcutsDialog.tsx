'use client';

import { useId, type RefObject } from 'react';

import Kbd from '@/components/review/Kbd';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import { shortcutsSetting } from '@/components/workspace/use-shortcuts';
import { cn } from '@/lib/utils';

/** `single`: a single character, so the switch turns it off. `needs`: the key does nothing without it. */
const SHORTCUTS: { keys: string[]; does: string; single: boolean; needs?: 'activity' | 'account' }[] = [
  { keys: ['j', 'k'], does: 'Next, previous finding', single: true },
  { keys: ['c'], does: 'Copy the suggested code, or the suggestion', single: true },
  { keys: ['r'], does: 'Resolve or reopen', single: true, needs: 'account' },
  { keys: ['d'], does: 'Dismiss or reopen', single: true, needs: 'account' },
  { keys: ['a'], does: 'Switch between the source and Activity', single: true, needs: 'activity' },
  { keys: ['?'], does: 'Show this list', single: true },
  { keys: ['↓', '↑'], does: 'Next, previous finding, in the list', single: false },
  { keys: ['Enter'], does: 'Open the finding and go to its note', single: false },
  { keys: ['Esc'], does: 'From a note, back to the list', single: false },
];

/** The keys of the workspace, and the switch that turns the single-character ones off (WCAG 2.1.4). */
export default function ShortcutsDialog({
  open,
  enabled,
  hasActivity,
  hasAccount,
  opener,
  onOpenChange,
}: {
  open: boolean;
  enabled: boolean;
  /** Without an Activity view there is nothing for `a` to switch to. */
  hasActivity: boolean;
  /** The review is the visitor's own, so findings can be marked. */
  hasAccount: boolean;
  /** What had focus when it was opened, by a key or a button: that gets it back. */
  opener: RefObject<HTMLElement | null>;
  onOpenChange: (open: boolean) => void;
}) {
  const switchId = useId();
  const has = { activity: hasActivity, account: hasAccount };
  const shortcuts = SHORTCUTS.filter(({ needs }) => needs === undefined || has[needs]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          opener.current?.focus({ preventScroll: true });
        }}
      >
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>They do nothing while you type or while a menu is open.</DialogDescription>
        </DialogHeader>
        <dl className="border-y border-border py-2 text-sm">
          {shortcuts.map(({ keys, does, single }) => (
            <div
              key={does}
              className={cn(
                'grid grid-cols-[5rem_minmax(0,1fr)] items-baseline py-1',
                single && !enabled && 'text-muted-foreground line-through',
              )}
            >
              <dt className="flex gap-1">
                {keys.map((key) => (
                  <Kbd key={key}>{key}</Kbd>
                ))}
              </dt>
              <dd>{does}</dd>
            </div>
          ))}
        </dl>
        <div className="flex items-start justify-between gap-4 text-sm">
          <div>
            <label htmlFor={switchId} className="font-semibold">
              Single-key shortcuts
            </label>
            <p id={`${switchId}-note`} className="text-muted-foreground">
              Turns the letters and ? on or off. Saved in this browser.
            </p>
          </div>
          <Switch
            id={switchId}
            checked={enabled}
            aria-describedby={`${switchId}-note`}
            onCheckedChange={shortcutsSetting.set}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
