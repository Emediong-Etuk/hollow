import { mkdir, readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { learn } from "../engine/learn.ts";
import type { RuleSet } from "../engine/ruleset.ts";
import { ModelClient, targetsFromEnv, type ModelCall } from "../llm/client.ts";
import { Scratch, ensureRoles } from "../pg/scratch.ts";
import { VALIDATION_DAYS, shopBackups } from "../shop/days.ts";
import { makeShopDump, type DumpMeta } from "../shop/load.ts";

// By default this learns the sample shop. For another database, pass --database and three healthy dumps, oldest first,
// each with a .meta.json beside it that holds its backup time.
const { values: a } = parseArgs({ options: { database: { type: "string", default: "shop" }, baselines: { type: "string" }, "max-age-hours": { type: "string", default: "26" }, seed: { type: "string", default: "42" }, validate: { type: "string", default: VALIDATION_DAYS }, days: { type: "string", default: "2026-12-10,2026-12-20,2026-12-28" }, out: { type: "string" } } });
const out = a.out ?? `rules/${a.database}.json`;
const targets = targetsFromEnv();
if (targets.length === 0) throw new Error("Learning needs a model. Set the MODEL_PRIMARY_* variables, see .env.example.");

await mkdir(".work", { recursive: true });
await mkdir("runs", { recursive: true });
await ensureRoles();
const baselines: { file: string; backupTime: Date }[] = [];
if (a.baselines) {
  for (const file of a.baselines.split(",")) baselines.push({ file, backupTime: new Date((JSON.parse(await readFile(`${file}.meta.json`, "utf8")) as DumpMeta).backup_time) });
} else for (const day of a.days.split(",")) {
  const file = `.work/baseline-${day}.dump`;
  const asOf = new Date(`${day}T02:30:00Z`);
  await makeShopDump(new Scratch(), { seed: Number(a.seed), asOf, file });
  baselines.push({ file, backupTime: asOf });
}
const validation = a.database === "shop" ? await shopBackups(Number(a.seed), a.validate.split(",")) : [];
const previous = await readFile(out, "utf8").then((t) => (JSON.parse(t) as RuleSet).version, () => 0);
const calls: ModelCall[] = [];
const client = new ModelClient({ targets, onCall: (c) => {
  calls.push(c);
  console.log(`  [${c.purpose}] ${c.model} attempt ${c.attempt}: ${c.status}, ${(c.ms / 1000).toFixed(1)}s, ${c.input_tokens ?? "?"} in, ${c.output_tokens ?? "?"} out${c.error ? `: ${c.error.slice(0, 200)}` : ""}`);
} });
const report = await learn({ database: a.database, version: previous + 1, baselines, validation, maxAgeHours: Number(a["max-age-hours"]), client, onEvent: (t) => console.log(t) });
const runFile = `runs/learn-${a.database === "shop" ? "" : `${a.database}-`}${report.started_at.replace(/[:.]/g, "-")}.json`;
await writeFile(runFile, JSON.stringify({ ...report, model_calls: calls }, null, 2) + "\n");
console.log(`\n${report.stopped_because}. Full record: ${runFile}`);
if (!report.rule_set) {
  console.log("No rule set was produced.");
  process.exitCode = 1;
} else {
  const { mutation: m, rules, sha256, version } = report.rule_set;
  await writeFile(out, JSON.stringify(report.rule_set, null, 2) + "\n");
  const sum = (k: "input_tokens" | "output_tokens") => calls.reduce((s, c) => s + (c[k] ?? 0), 0);
  console.log(`Rule set v${version}: ${rules.filter((r) => r.proven).length} proven and ${rules.filter((r) => !r.proven).length} unproven rules`);
  console.log(`Mutation score: ${m.caught} of ${m.valid} (${m.caught_by_rules} by the rules, the rest only by built-in checks)`);
  console.log(`Tokens: ${sum("input_tokens")} in, ${sum("output_tokens")} out, ${calls.length} calls`);
  console.log(`SHA-256 ${sha256}\nSaved to ${out}`);
}
