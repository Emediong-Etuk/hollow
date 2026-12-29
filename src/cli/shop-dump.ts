import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { applySabotage, type Sabotage } from "../engine/sabotage.ts";
import { readProfile } from "../engine/profile.ts";
import { Scratch, ensureRoles, withClient } from "../pg/scratch.ts";
import { makeShopDump } from "../shop/load.ts";

const DAMAGE: Record<string, Sabotage> = {
  swap_payments: { operator: "swap_foreign_keys", table: "payments", column: "order_id", count: 40, why: "Swap 40 payments to the wrong orders" },
};
const { values: a } = parseArgs({ options: { seed: { type: "string", default: "42" }, "as-of": { type: "string", default: "2026-12-29" }, damage: { type: "string" }, out: { type: "string" } } });
if (a.damage && !DAMAGE[a.damage]) throw new Error(`Unknown damage. Choose one of: ${Object.keys(DAMAGE).join(", ")}`);

const out = a.out ?? `.work/shop-${a["as-of"]}${a.damage ? `-${a.damage}` : ""}.dump`;
await mkdir(dirname(out), { recursive: true });
await ensureRoles();
const meta = await makeShopDump(new Scratch(), {
  seed: Number(a.seed), asOf: new Date(`${a["as-of"]}T02:30:00Z`), file: out,
  source: `sample shop, seed ${a.seed}${a.damage ? `, damaged: ${a.damage}` : ", healthy"}`,
  ...(a.damage ? { mutate: async (db) => {
    const r = await applySabotage(db, { ...DAMAGE[a.damage!]!, id: "cli", seed: 7 }, await withClient(db, "hollow_restore", readProfile));
    if (r.error) throw new Error(r.error);
    console.log(`Damaged ${r.changed} rows`);
  } } : {}),
});
console.log(`Wrote ${out}\n${JSON.stringify(meta, null, 2)}`);
