import { expect, it } from "vitest";
import { ruleSchema } from "../src/agents/agents.ts";
import { sabotageSchema } from "../src/engine/sabotage.ts";

const rule = { title: "A rule", plain_english: "It holds.", tables: ["orders"], sql: "SELECT id FROM orders", severity: "low", reasoning: "" };
it("tidies rule IDs instead of refusing the answer", () => {
  const id = (s: string) => ruleSchema.parse({ ...rule, id: s }).id;
  expect([id("Paid-Orders!"), id("ok_id"), id("1st rule"), id("x".repeat(90)).length]).toEqual(["paid_orders_", "ok_id", "r_1st_rule", 60]);
});
it("pulls sabotage sizes into the allowed range, and refuses unknown operators", () => {
  const s = { operator: "scale_amounts", table: "t", column: "c", factor: 0, count: 9000.4 };
  expect(sabotageSchema.parse(s)).toMatchObject({ factor: 0.01, count: 500 });
  expect(sabotageSchema.safeParse({ ...s, operator: "drop_table" }).success).toBe(false);
  expect(sabotageSchema.safeParse({ ...s, count: "9; DROP TABLE t" }).success).toBe(false);
});
