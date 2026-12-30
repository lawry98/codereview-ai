'use client';

import { type ComponentType, type KeyboardEvent, type RefObject, useRef, useState } from 'react';

export interface MenuOnDemandProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The button of the menu, which was on the page before it. */
  button: RefObject<HTMLButtonElement | null>;
}

/**
 * A menu of the header. It is on every page and rarely used, so its code loads when somebody comes near the button. The
 * menu stands under the button's parent, which has to be positioned.
 */
export function useMenuOnDemand<Props extends MenuOnDemandProps>(
  load: () => Promise<{ default: ComponentType<Props> }>,
  /** For the message when it does not load: "The theme menu". */
  name: string,
) {
  const button = useRef<HTMLButtonElement>(null);
  const [Menu, setMenu] = useState<ComponentType<Props> | null>(null);
  const [open, setOpen] = useState(false);

  const preload = () => {
    if (Menu !== null) return;
    load().then(
      (loaded) => setMenu(() => loaded.default),
      (error: unknown) => {
        console.error(`${name} could not be loaded:`, error);
        setOpen(false);
      },
    );
  };
  const show = () => {
    preload();
    setOpen(true);
  };

  return {
    Menu,
    open,
    setOpen,
    button,
    buttonProps: {
      'aria-haspopup': 'menu',
      'aria-expanded': open && Menu !== null,
      onPointerEnter: preload,
      onFocus: preload,
      onClick: show,
      onKeyDown: (event: KeyboardEvent) => {
        if (event.key !== 'ArrowDown') return;
        event.preventDefault();
        show();
      },
    },
  } as const;
}
