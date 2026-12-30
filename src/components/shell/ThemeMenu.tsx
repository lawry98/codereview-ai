'use client';

import type { ThemeOptionsProps } from '@/components/shell/ThemeOptions';
import { useMenuOnDemand } from '@/components/shell/use-menu-on-demand';
import { Button } from '@/components/ui/button';

const loadOptions = () => import('@/components/shell/ThemeOptions');

/**
 * The theme choice. The button looks and reads the same in every theme, because the server cannot know which one is
 * set; the menu, which only exists once opened in the browser, shows the current choice.
 */
export default function ThemeMenu() {
  const { Menu: Options, open, setOpen, button, buttonProps } = useMenuOnDemand<ThemeOptionsProps>(loadOptions, 'The theme menu');

  return (
    <span className="relative inline-flex">
      <Button ref={button} type="button" variant="icon" aria-label="Theme" {...buttonProps}>
        <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={1.5}>
          <circle cx="8" cy="8" r="5" />
          <path d="M8 3a5 5 0 0 1 0 10z" fill="currentColor" />
        </svg>
      </Button>
      {Options !== null && <Options open={open} onOpenChange={setOpen} button={button} />}
    </span>
  );
}
