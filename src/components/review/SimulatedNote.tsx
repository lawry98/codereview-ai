import { cn } from '@/lib/utils';

const REASONS = {
  recorded: 'Recorded with the built-in Mock provider, not a real AI model. It only matches patterns.',
  live: 'No AI provider is set up on this server, so the built-in Mock provider reviewed this. It only matches patterns.',
} as const;

/**
 * Says that a result did not come from a real AI model. Every simulated run shows it, once per page, from its first
 * event: `recorded` for replays and saved runs, `live` for a run made just now. It is plain text on purpose: amber
 * would read as a warning finding.
 */
export default function SimulatedNote({ kind, className }: { kind: keyof typeof REASONS; className?: string }) {
  return (
    <p className={cn('text-sm text-muted-foreground', className)}>
      <strong className="font-semibold text-foreground">Simulated.</strong> {REASONS[kind]}
    </p>
  );
}
