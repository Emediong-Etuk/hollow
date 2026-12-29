import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applySabotage, sabotageKey, sabotageProblem, type Sabotage } from "../src/engine/sabotage.ts";
import { readProfile, summariseRows, type Profile } from "../src/engine/profile.ts";
import { Scratch, withClient } from "../src/pg/scratch.ts";
import { shopDatabase } from "./helpers.ts";

const scratch = new Scratch();
let db: string;
let profile: Profile;
beforeAll(async () => { ({ db, profile } = await shopDatabase(scratch)); });
afterAll(() => scratch.dropAll());

const why = "";
const run = async (s: Sabotage, seed = 1) => {
  const copy = await scratch.create(db);
  const r = await applySabotage(copy, { ...s, id: "t", seed }, profile);
  const after = await withClient(copy, "hollow_restore", readProfile);
  const print = await withClient(copy, "hollow_restore", async (c) => (await c.query<{ h: string }>("SELECT md5(string_agg(t::text, '|' ORDER BY id)) AS h FROM payments t")).rows[0]!.h);
  await scratch.drop(copy);
  return { ...r, print, rows: Object.fromEntries(after.tables.map((t) => [t.name, t.rows])) };
};
const before = () => Object.fromEntries(profile.tables.map((t) => [t.name, t.rows]));

describe("operators", () => {
  it("swaps payments without changing any row count, and repeats exactly for the same seed", async () => {
    const s: Sabotage = { operator: "swap_foreign_keys", table: "payments", column: "order_id", count: 40, why };
    const [a, b, c] = [await run(s, 1), await run(s, 1), await run(s, 2)];
    expect(a.changed).toBeGreaterThan(35);
    expect(a.rows).toEqual(before());
    expect(a.print).toBe(b.print);
    expect(a.print).not.toBe(c.print);
  });
  it.each<[Sabotage, string, number]>([
    [{ operator: "delete_child_rows", table: "payments", count: 10, why }, "payments", -10],
    [{ operator: "duplicate_rows", table: "payments", count: 10, why }, "payments", 10],
    [{ operator: "scale_amounts", table: "payments", column: "amount_cents", factor: 10, count: 10, why }, "payments", 0],
    [{ operator: "shift_timestamps", table: "orders", column: "shipped_at", hours: -100, count: 10, why }, "orders", 0],
    [{ operator: "flip_status", table: "orders", column: "status", to: "cancelled", count: 10, why }, "orders", 0],
    [{ operator: "null_out_values", table: "orders", column: "shipped_at", count: 10, why }, "orders", 0],
  ])("%o", async (s, table, delta) => {
    const r = await run(s);
    expect(r.error).toBeUndefined();
    expect(r.changed).toBe(10);
    expect(r.rows[table]).toBe(before()[table]! + delta);
  });
  it("drops the newest day along with the rows that depend on it", async () => {
    const r = await run({ operator: "drop_newest_day", table: "orders", column: "placed_at", why });
    expect(r.error).toBeUndefined();
    expect(r.rows.orders).toBe(before().orders! - r.changed);
    expect(r.rows.order_items).toBeLessThan(before().order_items!);
  });
});

it("treats the same damage with another row count as one kind", () => {
  const s = { operator: "flip_status", table: "payments", column: "status", to: "failed", why } as const;
  expect(sabotageKey({ ...s, count: 28 })).toBe(sabotageKey({ ...s, count: 30 }));
  expect(sabotageKey({ ...s, count: 28 })).not.toBe(sabotageKey({ ...s, count: 28, to: "captured" }));
});

describe("damage that is not valid", () => {
  it("reports no change when the database refuses it", async () => {
    const r = await run({ operator: "duplicate_rows", table: "customers", count: 5, why });
    expect(r.changed).toBe(0);
    expect(r.error).toMatch(/unique/);
  });
  it.each<[Sabotage, RegExp]>([
    [{ operator: "swap_foreign_keys", table: "payments", column: "amount_cents", count: 5, why }, /not a foreign key/],
    [{ operator: "swap_foreign_keys", table: "pg_authid", column: "x", count: 5, why }, /no table/],
    [{ operator: "scale_amounts", table: "orders", column: "id", factor: 2, count: 5, why }, /Primary keys/],
    [{ operator: "flip_status", table: "orders", column: "status", to: "'; DROP TABLE orders; --", count: 5, why }, /not an existing value/],
    [{ operator: "null_out_values", table: "orders", column: "status", count: 5, why }, /cannot be empty/],
    [{ operator: "delete_child_rows", table: "customers", count: 5, why }, /no parent/],
  ])("%o", (s, reason) => expect(sabotageProblem(s, profile)).toMatch(reason));
});

describe("what the models may see", () => {
  it("describes flagged rows by range and status only", () => {
    const at = new Date("2026-01-01T00:00:00Z");
    expect(summariseRows([{ id: 4, status: "paid", email: "a@b.c", at, sum: null }, { id: 9, status: "paid", email: "d@e.f", at, sum: null }], profile))
      .toEqual({ id: "4 to 9", status: "paid x2", at: `${at.toISOString()} to ${at.toISOString()}`, sum: "empty in 2" });
  });
  it("never includes personal or free-text values", () => {
    const shown = JSON.stringify(profile);
    expect(shown).not.toMatch(/@example\.com|Gift wrap|Damaged on arrival|SKU-|\+000|Okafor/);
    expect(profile.tables.find((t) => t.name === "orders")!.columns.find((c) => c.name === "status")!.values).toHaveProperty("cancelled");
  });
});
