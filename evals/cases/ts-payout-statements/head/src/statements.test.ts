import { describe, expect, it } from "vitest";
import { buildStatements } from "./statements";
import type { Account, Payout } from "./types";

const accounts: Account[] = [
  { id: "acct-102", legalName: "Willow & Pine Studio", currency: "USD" },
  { id: "acct-101", legalName: "Brightwater Ceramics", currency: "EUR" },
  { id: "acct-103", legalName: "Northfield Supply Co", currency: "USD" },
];

function payout(id: string, accountId: string, amountCents: number, status: Payout["status"] = "paid"): Payout {
  return { id, accountId, amountCents, status };
}

describe("buildStatements", () => {
  it("totals paid payouts per account, ordered by legal name", () => {
    const statements = buildStatements(accounts, [
      payout("po-1", "acct-102", 12_500),
      payout("po-2", "acct-101", 4_000),
      payout("po-3", "acct-102", 7_500),
      payout("po-4", "acct-102", 3_300, "pending"),
    ]);
    expect(statements).toEqual([
      { accountId: "acct-101", legalName: "Brightwater Ceramics", currency: "EUR", payoutCount: 1, totalCents: 4_000 },
      { accountId: "acct-102", legalName: "Willow & Pine Studio", currency: "USD", payoutCount: 2, totalCents: 20_000 },
    ]);
  });

  it("leaves out accounts whose payouts all failed or are still pending", () => {
    const statements = buildStatements(accounts, [
      payout("po-5", "acct-103", 9_900, "failed"),
      payout("po-6", "acct-103", 1_200, "pending"),
    ]);
    expect(statements).toEqual([]);
  });
});
