/**
 * The evaluation set: 20 damaged and 10 healthy shop backups. The agents never see this folder, and nothing in src/
 * may import it (test/eval.test.ts checks). The damage is written here as plain SQL, separately from src/engine/sabotage.ts.
 * Cases were chosen for what goes wrong in real life, and include some that no data check may be able to see.
 */
import { DEFAULT_PROFILE, type ShopProfile } from "../src/shop/generate.ts";

export interface Case {
  id: string;
  seed: number;
  /** The night of the backup. */
  day: string;
  title: string;
  /** What the right answer is. */
  damaged: boolean;
  /** Is this kind of damage one the Saboteur can choose? */
  in_saboteur_list?: boolean;
  /** Damage to the live database, before the backup is made. $rows(table, where, n) becomes a repeatable random pick. */
  sql?: string;
  /** Damage while making or storing the backup file. */
  file?: { leave_out_data_of: string } | { keep: number } | { flip_bytes_at: number } | { days_old: number };
  profile?: Partial<ShopProfile>;
}

const pick = (table: string, n: number, where = "true") => `(SELECT id FROM ${table} WHERE ${where} ORDER BY md5(id::text || 'eval') LIMIT ${n})`;
/** Rotates a column between the picked rows. */
const rotate = (table: string, column: string, n: number) => `
  WITH p AS (SELECT id, ${column} AS v, row_number() OVER (ORDER BY md5(id::text || 'eval')) AS k FROM ${table} WHERE id IN ${pick(table, n)}),
       q AS (SELECT a.id, b.v FROM p a JOIN p b ON b.k = a.k % ${n} + 1)
  UPDATE ${table} t SET ${column} = q.v FROM q WHERE q.id = t.id AND t.${column} <> q.v`;

const known: Omit<Case, "id" | "seed" | "day" | "damaged" | "in_saboteur_list">[] = [
  { title: "25 payments attached to the wrong orders", sql: rotate("payments", "order_id", 25) },
  { title: "30 order lines attached to the wrong orders", sql: rotate("order_items", "order_id", 30) },
  { title: "30 orders attached to the wrong customers", sql: rotate("orders", "customer_id", 30) },
  { title: "20 order totals stored 100 times too large", sql: `UPDATE orders SET total_cents = total_cents * 100 WHERE id IN ${pick("orders", 20, "total_cents > 0")}` },
  { title: "30 payments deleted", sql: `DELETE FROM payments p WHERE id IN ${pick("payments", 30, "NOT EXISTS (SELECT 1 FROM refunds r WHERE r.payment_id = payments.id)")}` },
  { title: "40 shipping times moved back three days", sql: `UPDATE orders SET shipped_at = shipped_at - interval '72 hours' WHERE id IN ${pick("orders", 40, "shipped_at IS NOT NULL")}` },
  { title: "20 payments recorded twice", sql: `INSERT INTO payments (order_id, method, status, currency, amount_cents, created_at) SELECT order_id, method, status, currency, amount_cents, created_at FROM payments WHERE id IN ${pick("payments", 20, "status = 'captured'")}` },
  { title: "25 delivered orders set back to paid", sql: `UPDATE orders SET status = 'paid' WHERE id IN ${pick("orders", 25, "status = 'delivered'")}` },
  { title: "The shipping date of 25 orders blanked out", sql: `UPDATE orders SET shipped_at = NULL WHERE id IN ${pick("orders", 25, "shipped_at IS NOT NULL")}` },
  { title: "The newest day of orders missing", sql: `
      CREATE TEMP TABLE gone AS SELECT id FROM orders WHERE placed_at >= (SELECT date_trunc('day', max(placed_at)) FROM orders);
      DELETE FROM refunds WHERE payment_id IN (SELECT id FROM payments WHERE order_id IN (SELECT id FROM gone));
      DELETE FROM payments WHERE order_id IN (SELECT id FROM gone); DELETE FROM order_items WHERE order_id IN (SELECT id FROM gone);
      DELETE FROM stock_movements WHERE order_id IN (SELECT id FROM gone); DELETE FROM orders WHERE id IN (SELECT id FROM gone)` },
];
const unknown: typeof known = [
  { title: "The data of order_items left out of the backup", file: { leave_out_data_of: "order_items" } },
  { title: "The file cut off at 70%", file: { keep: 0.7 } },
  { title: "A four-day-old file sent as tonight's backup", file: { days_old: 4 } },
  { title: "The link from payments to orders no longer enforced", sql: "ALTER TABLE payments DROP CONSTRAINT payments_order_id_fkey" },
  { title: "The order ID counter behind its table", sql: "SELECT setval('orders_id_seq', (SELECT max(id) - 200 FROM orders))" },
  { title: "30 payments recorded in the wrong currency", sql: `UPDATE payments SET currency = CASE currency WHEN 'NGN' THEN 'GBP' ELSE 'NGN' END WHERE id IN ${pick("payments", 30)}` },
  { title: "The last 40% of stock movements never loaded", sql: "DELETE FROM stock_movements WHERE id > (SELECT max(id) * 0.6 FROM stock_movements)" },
  { title: "Cents lost from 60 order lines by rounding", sql: `UPDATE order_items SET line_total_cents = line_total_cents / 100 * 100 WHERE id IN ${pick("order_items", 60, "line_total_cents % 100 <> 0")}` },
  { title: "50 customer names garbled by a wrong text encoding", sql: `UPDATE customers SET full_name = replace(replace(full_name, 'a', 'Ã¡'), 'e', 'Ã©') WHERE id IN ${pick("customers", 50)}` },
  { title: "64 bytes overwritten in the middle of the file", file: { flip_bytes_at: 0.5 } },
];
const healthy: { title: string; profile: Partial<ShopProfile> }[] = [
  { title: "An ordinary shop", profile: {} },
  { title: "Twice as many refunds", profile: { refund: 0.12 } },
  { title: "Twice as many cancelled orders", profile: { cancelled: 0.14 } },
  { title: "Many free orders", profile: { freeOrder: 0.08 } },
  { title: "Many days with no sales", profile: { quietDay: 0.25 } },
  { title: "Many orders paid in two parts", profile: { instalments: 0.25 } },
  { title: "Many failed payment attempts", profile: { failedPayment: 0.15 } },
  { title: "Half the usual orders", profile: { ordersPerDay: 5 } },
  { title: "Busier than usual", profile: { ordersPerDay: 14 } },
  { title: "A little more of everything unusual", profile: { refund: 0.09, cancelled: 0.1, freeOrder: 0.04, quietDay: 0.1, instalments: 0.12, failedPayment: 0.08 } },
];

export const CASES: Case[] = [
  ...known.map((c) => ({ ...c, damaged: true, in_saboteur_list: true })),
  ...unknown.map((c) => ({ ...c, damaged: true, in_saboteur_list: false })),
  ...healthy.map((c) => ({ ...c, damaged: false })),
].map((c, i) => ({ ...c, id: `case-${String(i + 1).padStart(2, "0")}`, seed: 9001 + i * 17, day: `2026-12-${String(5 + ((i * 7) % 24)).padStart(2, "0")}` }));

export const profileOf = (c: Case): ShopProfile => ({ ...DEFAULT_PROFILE, ...c.profile });
