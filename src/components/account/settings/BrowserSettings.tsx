'use client';

import { useId } from 'react';
import { useTheme } from 'next-themes';

import FactRow from '@/components/account/FactRow';
import { SettingsSection } from '@/components/account/settings/parts';
import { useHydrated } from '@/components/source/use-hydrated';
import { Switch } from '@/components/ui/switch';
import { shortcutsSetting, useShortcutsEnabled } from '@/components/workspace/use-shortcuts';

const THEMES = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
] as const;

/** What this browser remembers. It needs no account. */
export default function BrowserSettings() {
  const name = useId();
  // The server cannot know what is set, so its page has no choice marked.
  const hydrated = useHydrated();
  const { theme, setTheme } = useTheme();
  const shortcuts = useShortcutsEnabled();

  return (
    <SettingsSection id="browser">
      <FactRow title="Theme">
        {/* On touch the choices are taller than the line they stand in; the row does not grow by all of it. */}
        <div
          role="radiogroup"
          aria-label="Theme"
          className="flex flex-wrap gap-x-6 max-md:-mt-1.5 max-md:-mb-2.5 md:pointer-coarse:-my-[11.5px]"
        >
          {THEMES.map(({ value, label }) => (
            <label
              key={value}
              className="flex cursor-pointer items-center gap-2 text-foreground max-md:min-h-11 pointer-coarse:min-h-11"
            >
              <input
                type="radio"
                name={name}
                value={value}
                checked={hydrated && theme === value}
                onChange={() => setTheme(value)}
                className="size-4 cursor-pointer"
              />
              {label}
            </label>
          ))}
        </div>
      </FactRow>
      <FactRow
        title="Single-key shortcuts"
        control={
          <Switch
            aria-label="Single-key shortcuts"
            checked={shortcuts}
            onCheckedChange={shortcutsSetting.set}
            className="mt-0.5"
          />
        }
      >
        Letters and ? as shortcuts on a review. Arrows, Enter and Esc always work.
      </FactRow>
    </SettingsSection>
  );
}
