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

/**
 * Text, surface and edge of a severity badge. New code uses `SeverityMark` and `SeverityLabel` instead: severity is a
 * mark and one word, never a filled badge.
 */
export function getSeverityColor(severity: 'critical' | 'warning' | 'info'): string {
  switch (severity) {
    case 'critical':
      return 'bg-critical-surface text-critical border-critical-mark/40';
    case 'warning':
      return 'bg-warning-surface text-warning border-warning-mark/40';
    case 'info':
      return 'bg-info-surface text-info border-info-mark/40';
  }
}

/**
 * Get overall score color
 */
export function getScoreColor(score: number): string {
  if (score >= 8) return 'text-pass';
  if (score >= 5) return 'text-warning';
  return 'text-critical';
}

/**
 * Get overall score background color
 */
export function getScoreBgColor(score: number): string {
  if (score >= 8) return 'bg-surface-code border-pass/40';
  if (score >= 5) return 'bg-warning-surface border-warning-mark/40';
  return 'bg-critical-surface border-critical-mark/40';
}
