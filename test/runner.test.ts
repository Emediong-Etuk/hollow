import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Its own prefix, because start-up removes leftover scratch databases and other test files are using theirs.
const PREFIX = vi.hoisted(() => (process.env.SCRATCH_PREFIX = "hollowtest"));

import { config } from "../src/config.ts";
import type { FrozenRule } from "../src/engine/ruleset.ts";
import type { ModelTarget } from "../src/llm/client.ts";
import { Scratch, withClient } from "../src/pg/scratch.ts";
import { pgDump } from "../src/pg/tools.ts";
import type { Recipe } from "../src/shop/recipe.ts";
import { VisitorLimiter } from "../src/state/limits.ts";
import { QueueFullError, Runner, type RunnerOptions } from "../src/state/runner.ts";
import { Store, onlyIds, type NewDrill } from "../src/state/store.ts";
import { AS_OF, RULES, shopDatabase, tempDir, testRuleSet } from "./helpers.ts";

const NAME = "state_test";
const URL = `postgres://postgres@127.0.0.1:${config.scratchPort}/${NAME}`;
let store: Store;
let healthy: Buffer;
let ruleSet: ReturnType<typeof testRuleSet>;

beforeAll(async () => {
  const scratch = new Scratch();
  const { db, profile } = await shopDatabase(scratch);
  const file = join(await tempDir(), "h.dump");
  await pgDump(db, file);
  healthy = await readFile(file);
  ruleSet = testRuleSet(profile);
  await scratch.dropAll();
});
beforeEach(async () => {
  await withClient("postgres", "postgres", async (c) => {
    await c.query(`DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`);
    await c.query(`CREATE DATABASE ${NAME}`);
  });
  store = new Store(URL);
  await store.migrate();
  await store.addDatabase("shop", "Sample shop", true);
  await store.saveRuleSet(ruleSet, true);
});
afterEach(async () => {
  for (const r of running.splice(0)) await r.stop();
  await store.close();
});
afterAll(() => withClient("postgres", "postgres", (c) => c.query(`DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`)));

const running: Runner[] = [];
const runner = (o: Partial<RunnerOptions> = {}) => {
  const r = new Runner({ store, targets: [], idsOnly: () => false, ...o });
  running.push(r);
  return r;
};
const started = async (o: Partial<RunnerOptions> = {}) => {
  const r = runner(o);
  await r.start();
  return r;
};
const demo = (damage: Recipe["damage"], o: Partial<NewDrill> = {}): NewDrill => ({
  kind: "drill", databaseId: "shop", triggeredBy: "demo",
  backup: { databaseId: "shop", source: "demo", backupTime: AS_OF, recipe: { seed: 42, as_of: AS_OF.toISOString(), damage } }, ...o,
});
const row = async (id: string) => (await store.pool.query("SELECT * FROM drills WHERE id = $1", [id])).rows[0];
const steps = async (id: string) => (await store.pool.query<{ s: string }>("SELECT run || ':' || name AS s FROM drill_steps WHERE drill_id = $1 ORDER BY id", [id])).rows.map((r) => r.s);
const leftovers = () => withClient("postgres", "postgres", async (c) => (await c.query("SELECT 1 FROM pg_database WHERE starts_with(datname, $1)", [`${PREFIX}_`])).rowCount);

describe("the queue", () => {
  it("runs demos one after another, saves every step and leaves nothing behind", async () => {
    const r = await started();
    const [a, b] = [await r.submit(demo("swap_payments")), await r.submit(demo(null))];
    await r.idle();
    expect(await row(a.id)).toMatchObject({ status: "done", verdict: "HOLLOW", row_count_check: { passed: true } });
    expect(await row(b.id)).toMatchObject({ status: "done", verdict: "SAFE", row_count_check: { passed: true } });
    expect(await steps(a.id)).toEqual(["0:receive", "0:inspect", "0:restore", "0:checks", "0:verdict", "0:cleanup"]);
    expect(await leftovers()).toBe(0);
  });
  it("turns visitors away when it is full, but never a nightly run", async () => {
    const r = await started({ maxQueue: 1 });
    await r.submit(demo(null));
    await expect(r.submit(demo(null))).rejects.toThrow(QueueFullError);
    await r.submit(demo(null, { triggeredBy: "nightly", idempotencyKey: "n" }));
    await r.idle();
  });
  it("returns the first drill when the same nightly request arrives twice, even at the same moment", async () => {
    const r = await started();
    const send = () => r.submit({ kind: "drill", databaseId: "shop", triggeredBy: "nightly", idempotencyKey: "shop-2026-12-28", backup: { databaseId: "shop", source: "nightly", backupTime: AS_OF, content: healthy } });
    const [a, b] = await Promise.all([send(), send()]);
    const c = await send();
    expect(new Set([a.id, b.id, c.id]).size).toBe(1);
    expect([a, b, c].filter((x) => x.created)).toHaveLength(1);
    await r.idle();
    expect((await row(a.id)).verdict).toBe("SAFE");
    const kept = await store.pool.query("SELECT content, bytes FROM backups");
    expect(kept.rows).toEqual([{ content: null, bytes: healthy.length }]);
    expect(await store.lastHealthyCounts("shop")).toMatchObject({ orders: expect.any(Number) });
  });
  it("does not say SAFE for a database that has no rules yet", async () => {
    await store.addDatabase("other", "Other", true);
    const r = await started();
    const { id } = await r.submit(demo(null, { databaseId: "other" }));
    await r.idle();
    expect((await row(id)).verdict).toBe("COULD_NOT_VERIFY");
  });
});

describe("restarts", () => {
  it("a drill cut off by a crash is run again and finishes", async () => {
    const { id } = await store.enqueue(demo("swap_payments"));
    const child = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", "test/fixtures/crash-mid-drill.ts"], { env: { ...process.env, STATE_DATABASE_URL: URL }, encoding: "utf8" });
    expect(child.signal).toBe("SIGKILL");
    expect((await row(id)).status).toBe("running");
    expect(await leftovers()).toBeGreaterThan(0);

    const r = runner();
    expect(await r.start()).toMatchObject({ requeued: [id], abandoned: [] });
    await r.idle();
    expect(await row(id)).toMatchObject({ status: "done", verdict: "HOLLOW", restarts: 1 });
    expect(await steps(id)).toEqual(["0:receive", "0:inspect", "0:restore", "1:receive", "1:inspect", "1:restore", "1:checks", "1:verdict", "1:cleanup"]);
    expect(await leftovers()).toBe(0);
  });
  it("after two restarts it gives up with COULD NOT VERIFY", async () => {
    const { id } = await store.enqueue(demo(null));
    await store.pool.query("UPDATE drills SET status = 'running', restarts = 2");
    const r = runner();
    expect(await r.start()).toMatchObject({ requeued: [], abandoned: [id] });
    expect(await row(id)).toMatchObject({ status: "done", verdict: "COULD_NOT_VERIFY" });
  });
});

it("a second copy of the app waits until the first has stopped", async () => {
  const first = await started();
  const second = runner();
  let leading = false;
  const start = second.start().then((x) => { leading = true; return x; });
  const { id } = await second.submit(demo(null));
  await new Promise((r) => setTimeout(r, 300));
  expect(leading).toBe(false);
  expect((await row(id)).status).toBe("queued");
  await first.stop();
  expect((await start).requeued).toEqual([]);
  await second.idle();
  expect(await row(id)).toMatchObject({ status: "done", verdict: "SAFE", restarts: 0 });
});

describe("learning through the queue", () => {
  const good: Omit<FrozenRule, "proven" | "caught"> = { id: "paid_in_full", title: RULES[0]!.title, plain_english: "x yz", tables: ["orders", "payments"], sql: RULES[0]!.sql, severity: "high", reasoning: "" };
  const replies: Record<string, unknown> = {
    Inspector: { rules: [good, { ...good, id: "bad_rule", title: "No order is ever cancelled", sql: "SELECT id, status, note FROM orders WHERE status = 'cancelled'" }, { ...good, id: "writes", title: "Writes", sql: "DELETE FROM orders" }] },
    Saboteur: { sabotages: [{ operator: "swap_foreign_keys", table: "payments", column: "order_id", count: 40, why: "" }, { operator: "null_out_values", table: "orders", column: "status", count: 5, why: "" }] },
  };
  const target: ModelTarget = { role: "primary", baseUrl: "https://model.test", apiKey: "k", model: "fake" };
  const learning = { seed: 42, days: ["2026-12-10", "2026-12-20", "2026-12-28"], maxAgeHours: 26 };
  let requests = 0;
  beforeEach(() => {
    requests = 0;
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      requests++;
      const system = JSON.parse(init.body as string).messages[0].content as string;
      const who = Object.keys(replies).find((k) => system.startsWith(`You are the ${k}`))!;
      return Response.json({ choices: [{ message: { content: JSON.stringify(replies[who]) } }] });
    });
  });
  afterEach(() => { vi.unstubAllGlobals(); });
  const submit = (r: Runner) => r.submit({ kind: "learn", databaseId: "shop", triggeredBy: "visitor_learning" });

  it("keeps what holds, reports what does not, and never replaces the active rules", async () => {
    const r = await started({ targets: [target], learning });
    const { id } = await submit(r);
    await r.idle();
    const { summary } = await row(id);
    expect(summary.stopped_because).toBe("Every valid sabotage was caught");
    expect(summary.rule_set.rules).toMatchObject([{ id: "paid_in_full", proven: true }]);
    expect(summary.rule_set.mutation).toMatchObject({ caught: 1, valid: 1 });
    expect(summary.rejected_rules.find((x: { rule: { id: string } }) => x.rule.id === "bad_rule")).toMatchObject({ status: "needs_human_review", flagged_rows: { status: expect.stringMatching(/^cancelled x/) } });
    expect(summary.rejected_rules.find((x: { rule: { id: string } }) => x.rule.id === "writes")).toMatchObject({ status: "rejected" });
    const invalid = await store.pool.query("SELECT invalid_reason FROM sabotages WHERE NOT valid");
    expect(invalid.rows).toEqual([{ invalid_reason: expect.stringMatching(/cannot be empty/) }]);
    expect((await store.activeRuleSet("shop"))!.ruleSet.sha256).toBe(ruleSet.sha256);
  });
  it("reuses the answers it already has after a restart", async () => {
    const r = await started({ targets: [target], learning });
    const { id } = await submit(r);
    await r.idle();
    const first = requests;
    expect(first).toBe(3);
    await store.pool.query("DELETE FROM sabotages");
    await store.pool.query("UPDATE drills SET status = 'running' WHERE id = $1", [id]);
    await r.stop();
    const again = runner({ targets: [target], learning });
    await again.start();
    await again.idle();
    expect((await row(id)).summary.rule_set.mutation.caught).toBe(1);
    expect(requests).toBe(first);
  });
  it("never holds up a drill, even while a model takes its time", async () => {
    let answer = () => {};
    const slow = new Promise<void>((ok) => { answer = ok; });
    const quick = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => { await slow; return quick(url, init); });
    const r = await started({ targets: [target], learning });
    const { id } = await submit(r);
    const drill = await r.submit(demo("swap_payments"));
    await vi.waitFor(async () => expect((await row(drill.id)).verdict).toBe("HOLLOW"), { timeout: 15_000 });
    expect((await row(id)).status).toBe("running");
    answer();
    await r.idle();
    expect((await row(id)).status).toBe("done");
  });
  it("pauses with a reason at the daily limit, while drills still work", async () => {
    const r = await started({ targets: [target], learning, modelCallsPerDay: 1 });
    const { id } = await submit(r);
    const drill = await r.submit(demo("swap_payments"));
    await r.idle();
    expect((await row(id)).summary.stopped_because).toMatch(/Learning paused.*limit of 1 model calls/);
    expect((await row(drill.id)).verdict).toBe("HOLLOW");
  });
});

describe("the store", () => {
  it("refuses a rule that was edited in the database", async () => {
    await store.pool.query("UPDATE rules SET sql = 'SELECT id FROM orders WHERE false'");
    await expect(store.activeRuleSet("shop")).rejects.toThrow(/does not match/);
  });
  it("keeps only IDs for databases whose rows are private", () => {
    expect(onlyIds({ id: 4, drill_id: "0a1b2c3d-0000-4000-8000-000000000000", email: "a@b.c", paid: 3, note_id: "a secret" })).toEqual({ id: 4, drill_id: "0a1b2c3d-0000-4000-8000-000000000000" });
  });
});

it("limits each visitor separately and lets them back in later", () => {
  const l = new VisitorLimiter(2, 60_000);
  expect([l.take("a", 0), l.take("a", 1000), l.take("a", 2000), l.take("b", 2000)]).toEqual([0, 0, 58, 0]);
  expect(l.take("a", 60_001)).toBe(0);
});
