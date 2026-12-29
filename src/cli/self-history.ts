/**
 * Makes three baseline backups of Hollow's own state database by really running Hollow: demos, uploads, a bad file,
 * a crash with recovery, and a short learning run. Nothing is inserted by hand, except where a comment says so.
 * Used once, before any nightly history existed. The three backups are minutes apart, not days.
 */
import { spawnSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { config } from "../config.ts";
import { loadRuleSet } from "../engine/ruleset.ts";
import { targetsFromEnv } from "../llm/client.ts";
import { Scratch, ensureRoles, withClient } from "../pg/scratch.ts";
import { sha256File } from "../pg/tools.ts";
import { readProfile } from "../engine/profile.ts";
import { applySabotage } from "../engine/sabotage.ts";
import { makeShopDump } from "../shop/load.ts";
import { DEMO_DAMAGE, cook, type DemoDamage, type Recipe } from "../shop/recipe.ts";
import { Runner } from "../state/runner.ts";
import { Store, type Trigger } from "../state/store.ts";

const NAME = "hollow_self";
const url = `postgres://postgres@127.0.0.1:${config.scratchPort}/${NAME}`;
const dir = ".work";
await mkdir(dir, { recursive: true });
await ensureRoles();
await withClient("postgres", "postgres", async (c) => {
  await c.query(`DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`);
  await c.query(`CREATE DATABASE ${NAME}`);
});
const store = new Store(url);
await store.migrate();
await store.addDatabase("shop", "Sample shop", true);
await store.addDatabase("hollow", "Hollow's own history", false);
await store.saveRuleSet(await loadRuleSet("rules/shop.json"), true);

const learning = { seed: 42, days: ["2026-12-10", "2026-12-20", "2026-12-28"], maxAgeHours: 26 };
const open = async (modelCallsPerDay = 0) => {
  const r = new Runner({ store, targets: targetsFromEnv(), idsOnly: (id) => id !== "shop", learning, modelCallsPerDay });
  await r.start();
  return r;
};
const recipe = (damage: DemoDamage | null, day = "2026-12-28"): Recipe => ({ seed: 42, as_of: `${day}T02:30:00.000Z`, damage });
const demo = (r: Runner, damage: DemoDamage | null) =>
  r.submit({ kind: "drill", databaseId: "shop", triggeredBy: "demo", backup: { databaseId: "shop", source: "demo", backupTime: new Date(recipe(null).as_of), recipe: recipe(damage) } });
const upload = async (r: Runner, databaseId: string, trigger: Trigger, day: string, change: (b: Buffer) => Buffer = (b) => b) => {
  const file = `${dir}/self-upload.dump`;
  const meta = await cook(new Scratch(), recipe(null, day), file);
  const content = change(await readFile(file));
  return r.submit({ kind: "drill", databaseId, triggeredBy: trigger, idempotencyKey: `${trigger}-${databaseId}-${day}-${content.length}`, backup: { databaseId, source: trigger, backupTime: new Date(meta.backup_time), content, rowCounts: meta.row_counts } });
};
const dump = async (n: number) => {
  const file = `${dir}/self-${n}.dump`;
  const backup_time = new Date().toISOString();
  const r = spawnSync(`${config.pgBin}/pg_dump`, ["-Fc", "--no-owner", "--no-privileges", "-f", file, url], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  await writeFile(`${file}.meta.json`, JSON.stringify({ database: "hollow", backup_time, sha256: await sha256File(file), row_counts: {}, source: "local Hollow run" }));
  console.log(`Wrote ${file}`);
};

// 1. Visitors try the demo.
let r = await open();
for (const d of [...(Object.keys(DEMO_DAMAGE) as DemoDamage[]), null]) await demo(r, d);
await r.idle();
await dump(1);

// 2. Uploads, one sent twice, one cut short, one for a database without rules, and learning that hits its limit.
for (const day of ["2026-12-24", "2026-12-25", "2026-12-26", "2026-12-26"]) { await upload(r, "shop", "nightly", day); await r.idle(); }
await upload(r, "shop", "manual", "2026-12-27", (b) => b.subarray(0, b.length / 2));
await upload(r, "hollow", "nightly", "2026-12-27");
// Damage that breaks more rows than Hollow keeps as a sample, so that a full count and a short list are seen as normal.
{
  const file = `${dir}/self-upload.dump`;
  const backupTime = new Date("2026-12-28T02:30:00Z");
  const meta = await makeShopDump(new Scratch(), { seed: 42, asOf: backupTime, file, mutate: async (db) => {
    const profile = await withClient(db, "hollow_restore", readProfile);
    await applySabotage(db, { operator: "scale_amounts", table: "orders", column: "total_cents", factor: 0.5, count: 200, why: "", id: "many", seed: 7 }, profile);
  } });
  await r.submit({ kind: "drill", databaseId: "shop", triggeredBy: "manual", idempotencyKey: "manual-many-rows", backup: { databaseId: "shop", source: "manual", backupTime, content: await readFile(file), rowCounts: meta.row_counts } });
}
await r.idle();
await r.stop();
r = await open(4);
await r.submit({ kind: "learn", databaseId: "shop", triggeredBy: "visitor_learning" });
await r.idle();
await dump(2);

// 3. A crash that is recovered, one that is given up on, and work still in progress while the backup is taken.
await r.stop();
await store.enqueue({ kind: "drill", databaseId: "shop", triggeredBy: "demo", backup: { databaseId: "shop", source: "demo", backupTime: new Date(recipe(null).as_of), recipe: recipe("swap_payments") } });
const crash = () => spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", "test/fixtures/crash-mid-drill.ts"], { env: { ...process.env, STATE_DATABASE_URL: url } });
crash();
r = await open();
await r.idle();
await r.stop();
await store.enqueue({ kind: "drill", databaseId: "shop", triggeredBy: "demo", backup: { databaseId: "shop", source: "demo", backupTime: new Date(recipe(null).as_of), recipe: recipe(null) } });
crash(); crash(); crash();
r = await open();
await upload(r, "shop", "nightly", "2026-12-28");
await r.idle();
const busy = await demo(r, "swap_payments");
await demo(r, null);
await new Promise<void>((ok) => r.on("step", (id: string, s: { name: string }) => { if (id === busy.id && s.name === "inspect") ok(); }));
await dump(3);
await r.stop();
await store.close();
