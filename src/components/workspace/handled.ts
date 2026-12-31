import type { WorkspaceAccount } from '@/components/workspace/workspace-account';
import type { FindingStatus } from '@/lib/account-protocol';

export type Handled = Exclude<FindingStatus, 'open'>;

/** How the owner of the review handled a finding. Null for an open one, and for everybody who is not the owner. */
export function handledAs(account: WorkspaceAccount | null, findingId: string): Handled | null {
  const status = account?.statusOf(findingId) ?? 'open';
  return status === 'open' ? null : status;
}
