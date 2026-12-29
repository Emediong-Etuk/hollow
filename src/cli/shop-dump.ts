import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { Scratch, ensureRoles } from "../pg/scratch.ts";
import { cook, recipeSchema } from "../shop/recipe.ts";

const { values: a } = parseArgs({ options: { seed: { type: "string", default: "42" }, "as-of": { type: "string", default: "2026-12-29" }, damage: { type: "string" }, out: { type: "string" } } });
const out = a.out ?? `.work/shop-${a["as-of"]}${a.damage ? `-${a.damage}` : ""}.dump`;
await mkdir(dirname(out), { recursive: true });
await ensureRoles();
const meta = await cook(new Scratch(), recipeSchema.parse({ seed: Number(a.seed), as_of: `${a["as-of"]}T02:30:00Z`, damage: a.damage ?? null }), out);
console.log(`Wrote ${out}\n${JSON.stringify(meta, null, 2)}`);
