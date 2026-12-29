/**
 * Tests the current shop rules on more healthy days, sets aside any that fail, replays the saved sabotages with the
 * same seeds, and freezes the result as a new version. No model is called.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { freezeRules, isCaught, type LearnReport } from "../engine/learn.ts";
import { runBuiltins } from "../engine/builtins.ts";
import { readProfile } from "../engine/profile.ts";
import { restoreWithRepairs } from "../engine/restore.ts";
import { loadRuleSet } from "../engine/ruleset.ts";
import { runRules } from "../engine/rules.ts";
import { applySabotage } from "../engine/sabotage.ts";
import { Scratch, ensureRoles, grantReadOnly, withClient } from "../pg/scratch.ts";
import { VALIDATION_DAYS, shopBackups } from "../shop/days.ts";

const { values: a } = parseArgs({ options: { run: { type: "string" } } });
if (!a.run) throw new Error("Usage: node src/cli/refreeze.ts --run runs/learn-....json");
const report = JSON.parse(await readFile(a.run, "utf8")) as LearnReport;
const current = await loadRuleSet("rules/shop.json");
if (report.rule_set?.sha256 !== current.sha256) throw new Error("That run did not produce the current rules.");
const { tables } = current.expectations;

await mkdir(".work", { recursive: true });
await ensureRoles();
const scratch = new Scratch();
const open = async (file: string) => {
  const r = await restoreWithRepairs(scratch, file);
  if (!r.database) throw new Error(r.reason);
  await grantReadOnly(r.database);
  return r.database;
};
try {
  const setAside: { id: string; title: string; reason: string }[] = [];
  let rules = current.rules;
  for (const b of await shopBackups(42, VALIDATION_DAYS.split(","))) {
    const db = await open(b.file);
    const bad = (await runRules(db, rules, tables)).filter((x) => x.outcome !== "pass");
    for (const x of bad) setAside.push({ id: x.rule_id, title: rules.find((r) => r.id === x.rule_id)!.title, reason: `${x.outcome} on the healthy backup of ${b.backupTime.toISOString().slice(0, 10)}, ${x.violations} rows` });
    rules = rules.filter((r) => !bad.some((x) => x.rule_id === r.id));
    await scratch.drop(db);
  }
  const [last] = await shopBackups(42, ["2026-12-28"]);
  const healthy = await open(last!.file);
  const profile = await withClient(healthy, "hollow_check", readProfile);
  for (const s of report.sabotages) {
    const db = await scratch.create(healthy);
    const { changed } = await applySabotage(db, s.sabotage, profile);
    if (changed !== s.rows_changed) throw new Error(`${s.sabotage.id} changed ${changed} rows, but ${s.rows_changed} in the saved run.`);
    await grantReadOnly(db);
    s.caught_by_rules = (await runRules(db, rules, tables)).filter((x) => x.outcome === "fail").map((x) => x.rule_id);
    if (s.valid) s.caught_by_builtins = (await runBuiltins(db, { expected: current.expectations, backupTime: last!.backupTime, previousCounts: current.expectations.row_counts })).filter((c) => c.outcome === "fail").map((c) => c.id);
    await scratch.drop(db);
  }
  const next = freezeRules({ database: "shop", version: current.version + 1 }, rules, report.sabotages, current.expectations);
  const file = `runs/refreeze-${next.created_at.replace(/[:.]/g, "-")}.json`;
  await writeFile(file, JSON.stringify({ from_run: a.run, set_aside: setAside, sabotages: report.sabotages, rule_set: next }, null, 2) + "\n");
  await writeFile("rules/shop.json", JSON.stringify(next, null, 2) + "\n");
  for (const x of setAside) console.log(`Set aside: ${x.title} (${x.reason})`);
  console.log(`Survivors: ${report.sabotages.filter((s) => s.valid && !isCaught(s)).map((s) => s.description).join("; ")}`);
  console.log(`Rule set v${next.version}: ${next.rules.length} rules, ${next.rules.filter((r) => r.proven).length} proven. Mutation score ${next.mutation.caught} of ${next.mutation.valid}. Saved ${file}`);
} finally {
  await scratch.dropAll();
}
