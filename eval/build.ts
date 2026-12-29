/** Builds the 30 backups once and writes the manifest. Run before scoring. It never opens a rule. */
import { open, rm, stat, truncate, writeFile } from "node:fs/promises";
import { loadRuleSet } from "../src/engine/ruleset.ts";
import { Scratch, ensureRoles, withClient } from "../src/pg/scratch.ts";
import { sha256File } from "../src/pg/tools.ts";
import { SHOP_TABLES, generateShop } from "../src/shop/generate.ts";
import { makeShopDump } from "../src/shop/load.ts";
import { CASES, profileOf } from "./cases.ts";

const DAY = 86_400_000;
const countsOf = (seed: number, asOf: Date, p: ReturnType<typeof profileOf>) => {
  const d = generateShop(seed, asOf, p);
  return Object.fromEntries(SHOP_TABLES.map((t) => [t, d[t].length]));
};
await ensureRoles();
const out = [];
for (const c of CASES) {
  const tonight = new Date(`${c.day}T02:30:00Z`);
  const profile = profileOf(c);
  const made = c.file && "days_old" in c.file ? new Date(tonight.getTime() - c.file.days_old * DAY) : tonight;
  const file = `eval/backups/${c.id}.dump`;
  const meta = await makeShopDump(new Scratch(), {
    seed: c.seed, asOf: made, profile, file,
    ...(c.sql ? { mutate: (db: string) => withClient(db, "hollow_restore", async (x) => {
      const r = await x.query(c.sql!);
      const results = Array.isArray(r) ? r : [r];
      if (!/ALTER TABLE|setval/.test(c.sql!) && results.every((y) => !y.rowCount)) throw new Error(`${c.id} changed nothing`);
    }) } : {}),
    ...(c.file && "leave_out_data_of" in c.file ? { dumpArgs: [`--exclude-table-data=${c.file.leave_out_data_of}`] } : {}),
  });
  await rm(`${file}.meta.json`);
  const size = (await stat(file)).size;
  if (c.file && "keep" in c.file) await truncate(file, Math.floor(size * c.file.keep));
  if (c.file && "flip_bytes_at" in c.file) {
    const h = await open(file, "r+");
    await h.write(Buffer.alloc(64, 0xa5), 0, 64, Math.floor(size * c.file.flip_bytes_at));
    await h.close();
  }
  out.push({
    id: c.id, file, sha256: await sha256File(file), seed: c.seed, backup_time: tonight.toISOString(), title: c.title, damaged: c.damaged,
    ...(c.damaged ? { in_saboteur_list: c.in_saboteur_list } : {}),
    // The row-count check gets tonight's live counts. For an old file that helps it: the file's own counts would have matched.
    recorded_counts: made === tonight ? meta.row_counts : countsOf(c.seed, tonight, profile),
    // What Hollow remembers from the healthy backup of the night before.
    previous_counts: countsOf(c.seed, new Date(tonight.getTime() - DAY), profile),
  });
}
const rules = await loadRuleSet("rules/shop.json");
const code: Record<string, string> = {};
for (const f of ["eval/cases.ts", "eval/build.ts", "eval/run.ts", "rules/shop.json"]) code[f] = await sha256File(f);
await writeFile("eval/manifest.json", JSON.stringify({ set: 1, built_at: new Date().toISOString(), rule_set: { version: rules.version, sha256: rules.sha256 }, code, cases: out }, null, 2) + "\n");
console.log(`Built ${out.length} backups: ${out.filter((x) => x.damaged).length} damaged, ${out.filter((x) => x.in_saboteur_list === false).length} of them not in the Saboteur's list`);
