import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

/** Why something the visitor asked for was refused, at the control that asked. It is announced when it appears. */
export default function FieldError({
  id,
  children,
  reason = null,
  className,
}: {
  id?: string;
  children: ReactNode;
  /** The exact rule behind the message. */
  reason?: string | null;
  className?: string;
}) {
  return (
    <div id={id} role="alert" className={cn('space-y-0.5 text-sm text-destructive [overflow-wrap:anywhere]', className)}>
      <p>{children}</p>
      {reason && <p>{reason}</p>}
    </div>
  );
}
