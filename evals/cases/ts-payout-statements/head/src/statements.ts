import type { Account, Payout } from "./types";

export interface Statement {
  accountId: string;
  legalName: string;
  currency: string;
  payoutCount: number;
  totalCents: number;
}

/** One statement per account with at least one paid payout, ordered by legal name. */
export function buildStatements(accounts: readonly Account[], payouts: readonly Payout[]): Statement[] {
  const statements: Statement[] = [];
  for (const account of accounts) {
    const paid = payouts.filter((payout) => payout.accountId === account.id && payout.status === "paid");
    if (paid.length === 0) continue;
    statements.push({
      accountId: account.id,
      legalName: account.legalName,
      currency: account.currency,
      payoutCount: paid.length,
      totalCents: paid.reduce((sum, payout) => sum + payout.amountCents, 0),
    });
  }
  return statements.sort((a, b) => a.legalName.localeCompare(b.legalName, "en"));
}
