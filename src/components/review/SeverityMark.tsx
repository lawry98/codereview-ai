import type { Severity } from '@/core/review/schema';
import { cn } from '@/lib/utils';

const MARKS: Record<Severity, { className: string; shape: React.ReactNode }> = {
  critical: { className: 'fill-critical-mark', shape: <path d="M6 .4L11.6 6 6 11.6.4 6z" /> },
  warning: { className: 'fill-warning-mark', shape: <path d="M6 .9l5.6 9.9H.4z" /> },
  info: { className: 'fill-none stroke-info-mark stroke-2', shape: <circle cx="6" cy="6" r="4.1" /> },
};

/**
 * The 12px severity mark: filled diamond, filled triangle, open ring. The shape says it without colour. It is hidden
 * from screen readers, so the severity must also be in text next to it (visible or `sr-only`).
 */
export default function SeverityMark({ severity, className }: { severity: Severity; className?: string }) {
  const mark = MARKS[severity] ?? MARKS.info;
  return (
    <svg
      viewBox="0 0 12 12"
      aria-hidden="true"
      data-severity-mark={severity}
      className={cn('block size-3 shrink-0', mark.className, className)}
    >
      {mark.shape}
    </svg>
  );
}
