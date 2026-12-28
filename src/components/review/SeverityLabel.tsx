import type { Severity } from '@/core/review/schema';
import { SEVERITY_LABELS } from '@/lib/categories';
import { cn } from '@/lib/utils';

const COLOURS: Record<Severity, string> = {
  critical: 'text-critical',
  warning: 'text-warning',
  info: 'text-info',
};

/** The severity as one word in its colour. The only coloured word of a finding, and never on a filled badge. */
export default function SeverityLabel({ severity, className }: { severity: Severity; className?: string }) {
  return (
    <span className={cn('font-semibold', COLOURS[severity], className)}>{SEVERITY_LABELS[severity] ?? severity}</span>
  );
}
