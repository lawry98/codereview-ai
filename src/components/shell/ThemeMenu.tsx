'use client';

import { useRef, useState, type ComponentType, type KeyboardEvent } from 'react';

import type { ThemeOptionsProps } from '@/components/shell/ThemeOptions';
import { Button } from '@/components/ui/button';

const loadOptions = () => import('@/components/shell/ThemeOptions');

/**
 * The theme choice. The button looks and reads the same in every theme, because the server cannot know which one is
 * set; the menu, which only exists once opened in the browser, shows the current choice. The menu is on every page and
 * rarely used, so it loads when somebody comes near the button.
 */
export default function ThemeMenu() {
  const button = useRef<HTMLButtonElement>(null);
  const [Options, setOptions] = useState<ComponentType<ThemeOptionsProps> | null>(null);
  const [open, setOpen] = useState(false);

  const load = () => {
    if (Options !== null) return;
    loadOptions().then(
      (loaded) => setOptions(() => loaded.default),
      (error: unknown) => {
        console.error('The theme menu could not be loaded:', error);
        setOpen(false);
      },
    );
  };
  const show = () => {
    load();
    setOpen(true);
  };

  return (
    <span className="relative inline-flex">
      <Button
        ref={button}
        type="button"
        variant="icon"
        aria-label="Theme"
        aria-haspopup="menu"
        aria-expanded={open && Options !== null}
        onPointerEnter={load}
        onFocus={load}
        onClick={show}
        onKeyDown={(event: KeyboardEvent) => {
          if (event.key !== 'ArrowDown') return;
          event.preventDefault();
          show();
        }}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={1.5}>
          <circle cx="8" cy="8" r="5" />
          <path d="M8 3a5 5 0 0 1 0 10z" fill="currentColor" />
        </svg>
      </Button>
      {Options !== null && <Options open={open} onOpenChange={setOpen} button={button} />}
    </span>
  );
}
