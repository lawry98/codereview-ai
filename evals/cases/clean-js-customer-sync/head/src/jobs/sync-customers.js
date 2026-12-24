const billing = require("../billing");
const db = require("../db");

const PAGE_SIZE = 100;

async function upsertCustomers(customers) {
  if (customers.length === 0) {
    return;
  }

  await db.query(
    `INSERT INTO customers (id, email, name, updated_at)
     SELECT id, email, name, updated_at
       FROM unnest($1::text[], $2::text[], $3::text[], $4::timestamptz[]) AS t (id, email, name, updated_at)
     ON CONFLICT (id) DO UPDATE
        SET email = EXCLUDED.email, name = EXCLUDED.name, updated_at = EXCLUDED.updated_at
      WHERE customers.updated_at < EXCLUDED.updated_at`,
    [
      customers.map((customer) => customer.id),
      customers.map((customer) => customer.email),
      customers.map((customer) => customer.name),
      customers.map((customer) => customer.updated_at),
    ],
  );
}

async function syncCustomers() {
  let cursor = null;
  let count = 0;
  do {
    const page = await billing.listCustomers({ cursor, limit: PAGE_SIZE });
    await upsertCustomers(page.data);
    count += page.data.length;
    cursor = page.next_cursor;
  } while (cursor);
  return count;
}

if (require.main === module) {
  syncCustomers()
    .then((count) => console.log(`Synced ${count} customers`))
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => db.pool.end());
}

module.exports = { syncCustomers };
