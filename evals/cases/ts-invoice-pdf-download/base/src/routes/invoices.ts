import { Router } from "express";
import { authenticated } from "../auth";
import { query } from "../db";

interface Invoice {
  id: string;
  number: string;
  status: "draft" | "open" | "paid" | "void";
  totalCents: number;
  currency: string;
  issuedAt: string | null;
}

export const invoicesRouter = Router();

invoicesRouter.get(
  "/",
  authenticated(async (_req, res, user) => {
    const invoices = await query<Invoice>(
      `SELECT id, number, status, total_cents AS "totalCents", currency, issued_at AS "issuedAt"
         FROM invoices
        WHERE account_id = $1
        ORDER BY created_at DESC
        LIMIT 100`,
      [user.accountId],
    );
    res.json({ invoices });
  }),
);

invoicesRouter.get(
  "/:id",
  authenticated(async (req, res, user) => {
    const [invoice] = await query<Invoice>(
      `SELECT id, number, status, total_cents AS "totalCents", currency, issued_at AS "issuedAt"
         FROM invoices
        WHERE id = $1 AND account_id = $2`,
      [req.params.id, user.accountId],
    );
    if (!invoice) {
      res.status(404).json({ error: "Invoice not found" });
      return;
    }
    res.json({ invoice });
  }),
);
