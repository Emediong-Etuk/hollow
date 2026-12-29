import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExpectations, freeze, type FrozenRule, type RuleSet } from "../src/engine/ruleset.ts";
import { readProfile, type Profile } from "../src/engine/profile.ts";
import { Scratch, ensureRoles, grantReadOnly, withClient } from "../src/pg/scratch.ts";
import { generateShop } from "../src/shop/generate.ts";
import { loadShop } from "../src/shop/load.ts";

export const AS_OF = new Date("2026-12-28T02:30:00Z");
export const tempDir = () => mkdtemp(join(tmpdir(), "hollow-test-"));

/** Hand-written rules, so these tests do not depend on what a model wrote. */
export const RULES: FrozenRule[] = [
  {
    id: "paid_in_full", title: "Paid orders are paid in full", plain_english: "The captured payments of a paid order add up to its total.",
    tables: ["orders", "payments"], severity: "high", reasoning: "test", proven: true, caught: 1,
    sql: `SELECT o.id, o.total_cents, coalesce(p.s, 0) AS paid FROM orders o LEFT JOIN (SELECT order_id, sum(amount_cents) AS s FROM payments WHERE status = 'captured' GROUP BY order_id) p ON p.order_id = o.id
          WHERE o.status IN ('paid', 'shipped', 'delivered') AND coalesce(p.s, 0) <> o.total_cents`,
  },
];

export async function shopDatabase(scratch: Scratch): Promise<{ db: string; profile: Profile }> {
  await ensureRoles();
  const db = await scratch.create();
  await loadShop(db, generateShop(42, AS_OF));
  await grantReadOnly(db);
  return { db, profile: await withClient(db, "hollow_check", readProfile) };
}

export const testRuleSet = (profile: Profile, rules: FrozenRule[] = RULES): RuleSet =>
  freeze({ database: "shop", version: 1, created_at: AS_OF.toISOString(), mutation: { caught: 9, valid: 10, caught_by_rules: 9 }, expectations: buildExpectations([profile], 26), rules });
