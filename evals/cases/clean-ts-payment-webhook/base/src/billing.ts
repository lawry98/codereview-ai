import { Pool } from "pg";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

/** Marks an open invoice as paid by the given payment. Repeating the call for a paid invoice changes nothing. */
export async function markInvoicePaid(invoiceId: string, paymentId: string): Promise<void> {
  await pool.query(
    `UPDATE invoices
        SET status = 'paid', payment_id = $2, paid_at = now()
      WHERE id = $1 AND status = 'open'`,
    [invoiceId, paymentId],
  );
}
