'use client';

import { useId } from 'react';

import ByokPanel from '@/components/ByokPanel';
import CreditsNotice, { creditsTone, type CreditsSummary } from '@/components/CreditsNotice';
import ServerLine from '@/components/launch/ServerLine';
import { Switch } from '@/components/ui/switch';
import type { Byok } from '@/core/byok';
import { cn } from '@/lib/utils';

/** What the multi-agent switch does, without a measured claim. */
export const MULTI_AGENT_NOTE =
  'Four specialists review in parallel, then a verifier checks each finding. Slower, still one free run. On some ' +
  'servers it also runs a test to prove a bug.';
/** The same with the visitor's own key, which uses no free runs. */
export const MULTI_AGENT_NOTE_BYOK = MULTI_AGENT_NOTE.replace('Slower, still one free run.', 'Slower.');

export interface RunOptionsProps {
  /** Null hides the switch: pasted code has one review mode. */
  multiAgent: { checked: boolean; onChange: (checked: boolean) => void; noteId: string } | null;
  credits: CreditsSummary | null;
  exhausted: boolean;
  byok: Byok | null;
  /** A new object opens the form for the key. */
  keyRequest: object | null;
  onByokChange: (byok: Byok | null) => void;
  className?: string;
}

/** What applies to the next live review, whatever starts it: its mode, who pays for it, and what the server runs. */
export default function RunOptions({
  multiAgent,
  credits,
  exhausted,
  byok,
  keyRequest,
  onByokChange,
  className,
}: RunOptionsProps) {
  const switchId = useId();
  const status = { credits, byokActive: byok !== null, exhausted };
  const tone = creditsTone(status);

  return (
    <section aria-label="Run options" className={cn('space-y-3 border-t border-border pt-3', className)}>
      {multiAgent && (
        <div className="flex items-start justify-between gap-4 text-sm">
          <div>
            <label htmlFor={switchId} className="font-semibold">
              Multi-agent review
            </label>
            <p id={multiAgent.noteId} className="text-muted-foreground">
              {byok === null ? MULTI_AGENT_NOTE : MULTI_AGENT_NOTE_BYOK}
            </p>
          </div>
          <Switch
            id={switchId}
            checked={multiAgent.checked}
            onCheckedChange={multiAgent.onChange}
            aria-describedby={multiAgent.noteId}
          />
        </div>
      )}
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2">
        {/* An applied key comes first: it is why free runs are not used. */}
        <CreditsNotice
          {...status}
          className={cn(tone === 'exhausted' && 'basis-full', tone === 'byok' && '-mt-1 order-1 basis-full')}
        />
        <ByokPanel
          value={byok}
          onChange={onByokChange}
          prominent={tone === 'exhausted'}
          openRequest={keyRequest}
        />
      </div>
      <ServerLine byokActive={byok !== null} />
    </section>
  );
}
