import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { makeRestorer } from "../agents/agents.ts";
import { runDrill } from "../engine/drill.ts";
import { loadRuleSet } from "../engine/ruleset.ts";
import { ModelClient, targetsFromEnv } from "../llm/client.ts";
import type { DumpMeta } from "../shop/load.ts";

const { values: a, positionals } = parseArgs({ allowPositionals: true, options: { rules: { type: "string", default: "rules/shop.json" }, "backup-time": { type: "string" }, json: { type: "boolean", default: false } } });
const file = positionals[0];
if (!file) throw new Error("Usage: npm run drill -- <file> [--backup-time 2026-12-29T02:30:00Z] [--rules rules/shop.json] [--json]");
const meta = await readFile(`${file}.meta.json`, "utf8").then((t) => JSON.parse(t) as DumpMeta, () => null);
const time = a["backup-time"] ?? meta?.backup_time;
if (!time) throw new Error("There is no .meta.json next to this file, so pass --backup-time.");

const targets = targetsFromEnv();
const report = await runDrill({
  file, backupTime: new Date(time), ruleSet: await loadRuleSet(a.rules), previousCounts: null,
  ...(targets.length ? { askRestorer: makeRestorer(new ModelClient({ targets })) } : {}),
  onStep: (s) => { if (!a.json) console.log(`${s.name.padEnd(8)} ${String(s.ms).padStart(6)} ms  ${s.summary}`); },
});
if (a.json) console.log(JSON.stringify(report, null, 2));
else {
  console.log(`\n${report.verdict.replaceAll("_", " ")}`);
  for (const r of report.reasons) console.log(`  - ${r}`);
  for (const w of report.warnings) console.log(`  ! ${w}`);
}
process.exitCode = report.verdict === "SAFE" ? 0 : report.verdict === "HOLLOW" ? 1 : 2;
