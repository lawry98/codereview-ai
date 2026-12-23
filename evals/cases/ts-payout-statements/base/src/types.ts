export interface Account {
  id: string;
  legalName: string;
  /** ISO 4217 code; every payout of the account is in this currency. */
  currency: string;
}

export interface Payout {
  id: string;
  accountId: string;
  amountCents: number;
  status: "pending" | "paid" | "failed";
}

/** The month's ledger export: every active account and every payout created in the month. */
export interface LedgerExport {
  month: string;
  accounts: Account[];
  payouts: Payout[];
}
