/** Scores Hollow and the row-count check on the committed backups. Calls no model. */
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { cpus } from "node:os";
import { runDrill } from "../src/engine/drill.ts";
import { rowCountCheck } from "../src/engine/row-count.ts";
import { loadRuleSet } from "../src/engine/ruleset.ts";
import { ensureRoles } from "../src/pg/scratch.ts";
import { sha256File } from "../src/pg/tools.ts";

interface ManifestCase { id: string; file: string; sha256: string; backup_time: string; title: string; damaged: boolean; in_saboteur_list?: boolean; recorded_counts: Record<string, number>; previous_counts: Record<string, number> }
const manifest = JSON.parse(await readFile("eval/manifest.json", "utf8")) as { set: number; rule_set: { version: number; sha256: string }; code: Record<string, string>; cases: ManifestCase[] };
const ruleSet = await loadRuleSet("rules/shop.json");
if (ruleSet.sha256 !== manifest.rule_set.sha256) throw new Error("rules/shop.json is not the rule set named in the manifest.");
for (const [f, h] of Object.entries(manifest.code)) if ((await sha256File(f)) !== h) throw new Error(`${f} changed after the manifest was written.`);

await ensureRoles();
interface Scored {
  id: string; title: string; damaged: boolean; in_saboteur_list?: boolean;
  hollow: { verdict: string; ms: number; reasons: string[]; warnings: string[]; failed_checks: { id: string; kind: string }[] };
  row_count: { verdict: string; reason: string; ms: number };
}
const cases: Scored[] = [];
for (const c of manifest.cases) {
  if ((await sha256File(c.file)) !== c.sha256) throw new Error(`${c.file} does not match the manifest.`);
  // No Restorer is passed, so an unknown restore error cannot reach a model.
  const r = await runDrill({ file: c.file, backupTime: new Date(c.backup_time), ruleSet, previousCounts: c.previous_counts });
  const step = (n: string) => r.steps.find((s) => s.name === n)?.ms ?? 0;
  const simple = rowCountCheck(r, c.recorded_counts);
  cases.push({
    id: c.id, title: c.title, damaged: c.damaged, ...(c.in_saboteur_list === undefined ? {} : { in_saboteur_list: c.in_saboteur_list }),
    hollow: { verdict: r.verdict, ms: r.ms, reasons: r.reasons, warnings: r.warnings, failed_checks: r.checks.filter((k) => k.outcome === "fail").map((k) => ({ id: k.id, kind: k.kind })) },
    // Both methods share one restore, so its time counts for both.
    row_count: { verdict: simple.passed === null ? "COULD_NOT_VERIFY" : simple.passed ? "SAFE" : "HOLLOW", reason: simple.reason, ms: step("receive") + step("inspect") + step("restore") + r.count_ms },
  });
}
const median = (x: number[]) => { const s = [...x].sort((a, b) => a - b); return s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2; };
const score = (m: "hollow" | "row_count") => {
  const bad = cases.filter((c) => c.damaged);
  const good = cases.filter((c) => !c.damaged);
  const hit = (xs: typeof cases) => xs.filter((c) => c[m].verdict === "HOLLOW").length;
  const ms = cases.map((c) => c[m].ms);
  return {
    caught: hit(bad), damaged: bad.length, caught_not_in_saboteur_list: hit(bad.filter((c) => !c.in_saboteur_list)), not_in_saboteur_list: bad.filter((c) => !c.in_saboteur_list).length,
    false_alarms: hit(good), healthy: good.length, could_not_verify: cases.filter((c) => c[m].verdict === "COULD_NOT_VERIFY").length,
    could_not_verify_on_healthy: good.filter((c) => c[m].verdict === "COULD_NOT_VERIFY").length, median_ms: median(ms), slowest_ms: Math.max(...ms),
  };
};
const run_at = new Date().toISOString();
const result = {
  run_at, set: manifest.set, commit: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  uncommitted_changes: execFileSync("git", ["status", "--porcelain", "--", "src", "rules", "eval"], { encoding: "utf8" }).trim() !== "",
  machine: `${cpus().length} x ${cpus()[0]?.model ?? "unknown CPU"}, Node ${process.version}`, rule_set: manifest.rule_set,
  hollow: score("hollow"), row_count: score("row_count"), cases,
};
const out = `eval/results/set-${manifest.set}-${run_at.replace(/[:.]/g, "-")}.json`;
await writeFile(out, JSON.stringify(result, null, 2) + "\n");

for (const c of cases) console.log(`${c.id} ${c.damaged ? "damaged" : "healthy"}  Hollow: ${c.hollow.verdict.padEnd(16)} Row counts: ${c.row_count.verdict.padEnd(16)} ${c.title}`);
for (const [name, s] of [["Hollow", result.hollow], ["Row counts", result.row_count]] as const) {
  console.log(`\n${name}: caught ${s.caught} of ${s.damaged} (${s.caught_not_in_saboteur_list} of ${s.not_in_saboteur_list} outside the Saboteur's list), false alarms ${s.false_alarms} of ${s.healthy}, could not verify ${s.could_not_verify}, median ${s.median_ms} ms, slowest ${s.slowest_ms} ms`);
}
console.log(`\nSaved ${out}`);
