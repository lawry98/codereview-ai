import { clsx, type ClassValue } from "clsx"
import { extendTailwindMerge } from "tailwind-merge"

/**
 * tailwind-merge only knows Tailwind's default theme. Without these names it reads `text-code` as a colour, so
 * `cn('text-code', 'text-muted-foreground')` would silently drop the font size (same for the popover shadow).
 */
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: ["code"],
      shadow: ["popover"],
      animate: ["running", "disclose"],
    },
  },
})

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/**
 * Copy text to clipboard
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (err) {
    console.error('Failed to copy:', err);
    return false;
  }
}
