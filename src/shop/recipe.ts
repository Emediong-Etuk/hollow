import { stat, truncate } from "node:fs/promises";
import { z } from "zod";
import { readProfile } from "../engine/profile.ts";
import { applySabotage, type Sabotage } from "../engine/sabotage.ts";
import { withClient, type Scratch } from "../pg/scratch.ts";
import { makeShopDump, type DumpMeta } from "./load.ts";

/** Damage a visitor can choose. Each one really changes a restored copy or its dump file. */
type Damage = { label: string } & ({ sabotage: Sabotage } | { leaveOutDataOf: string } | { keepPartOfFile: number });
export const DEMO_DAMAGE = {
  swap_payments: { label: "Swap 40 payments to the wrong orders", sabotage: { operator: "swap_foreign_keys", table: "payments", column: "order_id", count: 40, why: "" } },
  shrink_totals: { label: "Take 20% off 30 order totals", sabotage: { operator: "scale_amounts", table: "orders", column: "total_cents", factor: 0.8, count: 30, why: "" } },
  missing_data: { label: "Leave one table's data out of the backup", leaveOutDataOf: "stock_movements" },
  cut_short: { label: "Cut the backup file short", keepPartOfFile: 0.6 },
} as const satisfies Record<string, Damage>;
export type DemoDamage = keyof typeof DEMO_DAMAGE;

/** Everything needed to make the same sample backup again, for example after a restart. */
export const recipeSchema = z.object({
  seed: z.number().int(),
  as_of: z.iso.datetime(),
  damage: z.enum(Object.keys(DEMO_DAMAGE) as [DemoDamage, ...DemoDamage[]]).nullable(),
});
export type Recipe = z.infer<typeof recipeSchema>;

export async function cook(scratch: Scratch, r: Recipe, file: string): Promise<DumpMeta> {
  const damage: Damage | null = r.damage && DEMO_DAMAGE[r.damage];
  const meta = await makeShopDump(scratch, {
    seed: r.seed, asOf: new Date(r.as_of), file, source: `sample shop, seed ${r.seed}, ${r.damage ?? "healthy"}`,
    ...(damage && "leaveOutDataOf" in damage ? { dumpArgs: [`--exclude-table-data=${damage.leaveOutDataOf}`] } : {}),
    ...(damage && "sabotage" in damage ? { mutate: async (db: string) => {
      const profile = await withClient(db, "hollow_restore", readProfile);
      const result = await applySabotage(db, { ...damage.sabotage, id: r.damage!, seed: 7 }, profile);
      if (result.changed === 0) throw new Error(`The damage was not applied: ${result.error ?? "no rows changed"}`);
    } } : {}),
  });
  if (damage && "keepPartOfFile" in damage) await truncate(file, Math.floor((await stat(file)).size * damage.keepPartOfFile));
  return meta;
}
