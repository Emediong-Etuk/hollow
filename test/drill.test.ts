import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { config } from "../src/config.ts";
import { runDrill, type DrillOptions } from "../src/engine/drill.ts";
import type { Profile } from "../src/engine/profile.ts";
import { restoreWithRepairs } from "../src/engine/restore.ts";
import { runRules } from "../src/engine/rules.ts";
import { applySabotage } from "../src/engine/sabotage.ts";
import { verifyRuleSet } from "../src/engine/ruleset.ts";
import { ModelUnavailableError } from "../src/errors.ts";
import { Scratch, withClient } from "../src/pg/scratch.ts";
import { pgDump } from "../src/pg/tools.ts";
import { AS_OF, RULES, shopDatabase, tempDir, testRuleSet } from "./helpers.ts";

const scratch = new Scratch();
let dir: string;
let db: string;
let profile: Profile;
let healthy: string;
beforeAll(async () => {
  dir = await tempDir();
  ({ db, profile } = await shopDatabase(scratch));
  healthy = join(dir, "healthy.dump");
  await pgDump(db, healthy);
});
afterAll(() => scratch.dropAll());

/** Copies the healthy shop, changes it, and dumps the copy. */
async function damaged(name: string, sql: string, dumpArgs: string[] = []): Promise<string> {
  const copy = await scratch.create(db);
  await withClient(copy, "hollow_restore", (c) => c.query(sql));
  const file = join(dir, `${name}.dump`);
  await pgDump(copy, file, dumpArgs);
  await scratch.drop(copy);
  return file;
}
const drill = (file: string, o: Partial<DrillOptions> = {}) => runDrill({ file, backupTime: AS_OF, ruleSet: testRuleSet(profile), previousCounts: null, ...o });

describe("verdicts on real files", () => {
  it("a healthy backup is SAFE, and nothing is left behind", async () => {
    const r = await drill(healthy);
    expect(r.reasons).toEqual([expect.stringMatching(/^The backup restored and 6 checks passed\. 1 check did not apply\./)]);
    expect(r.verdict).toBe("SAFE");
    expect(r.steps.map((s) => s.name)).toEqual(["receive", "inspect", "restore", "checks", "verdict", "cleanup"]);
  });
  it("swapped payments are HOLLOW, although every row count matches", async () => {
    const copy = await scratch.create(db);
    await applySabotage(copy, { operator: "swap_foreign_keys", table: "payments", column: "order_id", count: 40, why: "", id: "t", seed: 7 }, profile);
    const file = join(dir, "swapped.dump");
    await pgDump(copy, file);
    await scratch.drop(copy);
    const r = await drill(file);
    expect(r.verdict).toBe("HOLLOW");
    expect(r.row_counts).toEqual(Object.fromEntries(profile.tables.map((t) => [t.name, t.rows])));
    expect(r.rule_results[0]!.rows.length).toBeGreaterThan(0);
  });
  it("a file cut in half is HOLLOW, with a readable reason", async () => {
    const bytes = await readFile(healthy);
    const file = join(dir, "cut.dump");
    await writeFile(file, bytes.subarray(0, Math.floor(bytes.length / 2)));
    const r = await drill(file);
    expect(r.verdict).toBe("HOLLOW");
    expect(r.reasons[0]).toMatch(/damaged or cut short/);
    expect(r.steps.find((s) => s.name === "restore")!.summary).toMatch(/damaged or cut short/);
  });
  it.each([["empty", ""], ["not a backup", "hello, this is not a backup file at all"]])("a file that is %s is HOLLOW", async (name, content) => {
    const file = join(dir, `${name}.dump`);
    await writeFile(file, content);
    expect((await drill(file)).verdict).toBe("HOLLOW");
  });
  it("a table whose data was left out is HOLLOW", async () => {
    const file = await damaged("no-data", "SELECT 1", ["--exclude-table-data=stock_movements"]);
    const r = await drill(file);
    expect(r.verdict).toBe("HOLLOW");
    expect(r.reasons.join()).toMatch(/data for table stock_movements was left out/);
  });
});

describe("built-in checks", () => {
  const failing = async (file: string, o: Partial<DrillOptions> = {}) => (await drill(file, o)).checks.filter((c) => c.outcome === "fail").map((c) => c.id);
  it("a stale backup", async () => expect(await failing(healthy, { backupTime: new Date(AS_OF.getTime() + 5 * 86_400_000) })).toEqual(["builtin.freshness"]));
  it("a sharp drop since last time", async () => expect(await failing(healthy, { previousCounts: { orders: 9000 } })).toEqual(["builtin.row_drop"]));
  it("a missing constraint", async () => expect(await failing(await damaged("no-fk", "ALTER TABLE payments DROP CONSTRAINT payments_order_id_fkey"))).toEqual(["builtin.structure"]));
  it("a counter behind its table", async () => expect(await failing(await damaged("seq", "SELECT setval('orders_id_seq', 5)"))).toEqual(["builtin.sequences"]));
});

describe("problems on our side", () => {
  it("a slow rule is stopped and the verdict is COULD NOT VERIFY", async () => {
    const slow = { ...RULES[0]!, id: "slow", sql: "SELECT a.id FROM order_items a, order_items b, order_items c WHERE a.quantity + b.quantity + c.quantity < 0" };
    const r = await drill(healthy, { ruleSet: testRuleSet(profile, [slow]) });
    expect(r.rule_results[0]!.outcome).toBe("timeout");
    expect(r.verdict).toBe("COULD_NOT_VERIFY");
  });
  it("a full scratch disk is COULD NOT VERIFY, not HOLLOW", async () => {
    const r = await restoreWithRepairs(scratch, healthy, undefined, async () => ({
      code: 1, signal: null, timedOut: false, stdout: "", stderr: 'pg_restore: error: COPY failed for table "orders": ERROR:  could not extend file "base/1/2": No space left on device',
    }));
    expect(r.status).toBe("failed_on_our_side");
  });
  it("a restore killed for memory is on our side", async () => {
    const r = await restoreWithRepairs(scratch, healthy, undefined, async () => ({ code: null, signal: "SIGKILL", timedOut: false, stdout: "", stderr: "" }));
    expect(r.status).toBe("failed_on_our_side");
  });
  it("a rule set edited after freezing is refused", () => {
    const rs = testRuleSet(profile);
    expect(() => verifyRuleSet({ ...rs, mutation: { ...rs.mutation, caught: 10 } })).toThrow(/does not match/);
  });
});

describe("repairs", () => {
  it("creates a missing role that a policy needs, reports it and removes it", async () => {
    await withClient("postgres", "postgres", (c) => c.query("DROP ROLE IF EXISTS shop_app; CREATE ROLE shop_app"));
    const file = await damaged("policy", "ALTER TABLE orders ENABLE ROW LEVEL SECURITY; CREATE POLICY p ON orders TO shop_app USING (true)");
    await withClient("postgres", "postgres", (c) => c.query("DROP ROLE shop_app"));
    const r = await drill(file);
    expect(r.verdict).toBe("SAFE");
    expect(r.repairs).toMatchObject([{ repair: { action: "create_role", name: "shop_app" }, chosen_by: "code" }]);
    const left = await withClient("postgres", "postgres", (c) => c.query("SELECT 1 FROM pg_roles WHERE rolname = 'shop_app'"));
    expect(left.rowCount).toBe(0);
  });
  const odd = async () => ({ code: 1, signal: null, timedOut: false, stdout: "", stderr: "pg_restore: error: something new" });
  it("asks the Restorer only about unknown errors, and never repeats an action", async () => {
    let asked = 0;
    const r = await restoreWithRepairs(scratch, healthy, async () => { asked++; return { action: "retry_restore" }; }, odd);
    expect(asked).toBe(2);
    expect(r.status).toBe("failed_by_contents");
    expect(r.repairs).toHaveLength(1);
  });
  it("does not blame the backup when no model can look at an unknown error", async () => {
    const r = await restoreWithRepairs(scratch, healthy, async () => { throw new ModelUnavailableError("down"); }, odd);
    expect(r.status).toBe("failed_on_our_side");
  });
});

describe("the role that runs AI-written rules", () => {
  it("cannot write, even if a write got past the SQL gate", async () => {
    await withClient(db, "hollow_check", async (c) => {
      await expect(c.query("DELETE FROM payments")).rejects.toThrow(/read-only|permission denied/);
      await c.query("SET default_transaction_read_only = off");
      await expect(c.query("DELETE FROM payments")).rejects.toThrow(/permission denied/);
      await expect(c.query("SELECT pg_read_file('/etc/passwd')")).rejects.toThrow(/permission denied/);
    });
  });
  it("sees every row even when a table has row-level security", async () => {
    const copy = await scratch.create(db);
    await withClient(copy, "hollow_restore", (c) => c.query("ALTER TABLE orders ENABLE ROW LEVEL SECURITY"));
    const [r] = await runRules(copy, [{ id: "all", sql: "SELECT id FROM orders" }], ["orders"]);
    expect(r!.violations).toBe(profile.tables.find((t) => t.name === "orders")!.rows);
    await scratch.drop(copy);
  });
  it("runs on a server that only listens on this machine", () => {
    const out = execFileSync(join(config.pgBin, "psql"), ["-h", "127.0.0.1", "-p", String(config.scratchPort), "-U", "postgres", "-Atc", "SHOW listen_addresses"], { encoding: "utf8" });
    expect(out.trim()).toBe("127.0.0.1");
  });
});
