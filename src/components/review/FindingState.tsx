import { cn } from '@/lib/utils';
import { STATUS_LABELS, verificationLabel, type FindingView, type Verification } from '@/lib/review-model';

/** `data-verdict` values, as tests and the demo recorder read them. */
const VERDICT_HOOKS: Partial<Record<Verification, string>> = {
  verified: 'verified',
  not_verified: 'unverified',
  merged: 'merged',
  dropped: 'dropped',
};

/**
 * What the checks said about a finding, in one word group: how it left the result ("Merged into f2"), else its proof
 * ("Proven"), else its verdict ("Verified"). Only a proven finding is coloured. Renders nothing when the run has no
 * verification step.
 */
export default function FindingState({
  view,
  className,
}: {
  view: Pick<FindingView, 'verification' | 'mergedInto' | 'proof'>;
  className?: string;
}) {
  const leftOut = view.verification === 'merged' || view.verification === 'dropped';
  const proof = leftOut ? null : view.proof;
  const text = proof === null ? verificationLabel(view) : STATUS_LABELS[proof.status];
  if (text === null) return null;
  return (
    <span
      data-verdict={VERDICT_HOOKS[view.verification]}
      data-proof-status={proof?.status}
      className={cn(proof?.status === 'proven' ? 'font-semibold text-pass' : 'text-muted-foreground', className)}
    >
      {text}
    </span>
  );
}
