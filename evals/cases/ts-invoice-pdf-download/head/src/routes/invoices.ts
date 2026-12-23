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

interface InvoicePdf {
  number: string;
  pdf: Buffer | null;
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

invoicesRouter.get(
  "/:id/pdf",
  authenticated(async (req, res) => {
    const [invoice] = await query<InvoicePdf>("SELECT number, pdf FROM invoices WHERE id = $1", [req.params.id]);
    if (!invoice) {
      res.status(404).json({ error: "Invoice not found" });
      return;
    }
    if (!invoice.pdf) {
      res.status(409).json({ error: "The PDF for this invoice has not been generated yet" });
      return;
    }
    res.attachment(`${invoice.number}.pdf`).send(invoice.pdf);
  }),
);
