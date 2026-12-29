import { describe, expect, it } from "vitest";
import { SqlRejected, checkRuleSql } from "../src/engine/sql-gate.ts";

const TABLES = ["orders", "order_items", "payments"];

describe("allowed", () => {
  it.each([
    "SELECT id FROM orders WHERE total_cents < 0",
    "SELECT o.id FROM public.orders o LEFT JOIN (SELECT order_id, sum(line_total_cents) s FROM order_items GROUP BY 1) i ON i.order_id = o.id WHERE coalesce(i.s, 0) <> o.subtotal_cents;",
    "WITH p AS (SELECT order_id, count(*) n FROM payments GROUP BY order_id) SELECT * FROM p WHERE n > 5 -- note",
    "SELECT id FROM (SELECT id, lag(placed_at) OVER (ORDER BY id) AS prev, placed_at FROM orders) x WHERE prev > placed_at + interval '1 day'",
    "SELECT id FROM orders WHERE status = 'paid' AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.order_id = orders.id)",
    "SELECT order_id FROM payments UNION ALL SELECT order_id FROM order_items WHERE quantity <= 0",
    "SELECT id FROM orders WHERE date_trunc('day', placed_at)::date > shipped_at::date",
  ])("%s", async (sql) => expect(await checkRuleSql(sql, TABLES)).not.toMatch(/;\s*$/));
});

describe("refused", () => {
  it.each([
    ["a write", "DELETE FROM orders"],
    ["two statements", "SELECT 1 FROM orders; DROP TABLE orders"],
    ["a data-changing CTE", "WITH d AS (DELETE FROM orders RETURNING id) SELECT * FROM d"],
    ["SELECT INTO", "SELECT * INTO stolen FROM orders"],
    ["SELECT INTO inside a union", "SELECT * INTO stolen FROM orders UNION SELECT * FROM orders"],
    ["a row lock", "SELECT id FROM orders FOR UPDATE"],
    ["a system catalogue", "SELECT rolname FROM pg_roles"],
    ["another schema", "SELECT * FROM pg_catalog.pg_class"],
    ["an unknown table", "SELECT * FROM secrets"],
    ["reading files", "SELECT pg_read_file('/etc/passwd') FROM orders"],
    ["sleeping", "SELECT pg_sleep(100) FROM orders"],
    ["changing settings", "SELECT set_config('role', 'postgres', false) FROM orders"],
    ["a function used as a table", "SELECT * FROM generate_series(1, 1000000000)"],
    ["a schema-qualified lookalike", "SELECT evil.count(id) FROM orders"],
    ["a lookup type", "SELECT 'pg_authid'::regclass FROM orders"],
    ["the clock", "SELECT id FROM orders WHERE placed_at > CURRENT_DATE"],
    ["the clock as a string", "SELECT id FROM orders WHERE placed_at > 'now'::timestamptz"],
    ["COPY", "COPY orders TO PROGRAM 'sh'"],
    ["EXPLAIN ANALYZE", "EXPLAIN ANALYZE SELECT 1 FROM orders"],
    ["DO blocks", "DO $$ BEGIN END $$"],
    ["parameters", "SELECT id FROM orders WHERE id = $1"],
    ["nonsense", "SELEKT 1"],
    ["nothing", ""],
  ])("%s", async (_name, sql) => {
    await expect(checkRuleSql(sql, TABLES)).rejects.toThrow(SqlRejected);
  });
});
