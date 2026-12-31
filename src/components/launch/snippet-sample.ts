import type { SupportedLanguage } from '@/types';

/** What "Try a sample" puts into an empty editor: short, plausible, and with something to find. */
export const SNIPPET_SAMPLE: { language: SupportedLanguage; code: string } = {
  language: 'javascript',
  code: `const db = require('./db');

// Sends the orders of one customer, each with its items.
async function listOrders(req, res) {
  const { customerId, status } = req.query;
  let sql = "SELECT * FROM orders WHERE customer_id = " + customerId;
  if (status) {
    sql += " AND status = '" + status + "'";
  }

  const orders = await db.query(sql + ' ORDER BY id');
  orders.forEach(async (order) => {
    order.items = await db.query('SELECT * FROM items WHERE order_id = $1', [order.id]);
  });

  res.json(orders);
}

module.exports = { listOrders };
`,
};
