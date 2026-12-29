import { z } from "zod";
import { readProfile } from "../engine/profile.ts";
import { applySabotage, type Sabotage } from "../engine/sabotage.ts";
import { withClient, type Scratch } from "../pg/scratch.ts";
import { makeShopDump, type DumpMeta } from "./load.ts";

/** Damage a visitor can choose. Each one really changes a restored copy, which is then dumped again. */
export const DEMO_DAMAGE = {
  swap_payments: { label: "Swap 40 payments to the wrong orders", sabotage: { operator: "swap_foreign_keys", table: "payments", column: "order_id", count: 40, why: "" } },
  shrink_totals: { label: "Take 20% off 30 order totals", sabotage: { operator: "scale_amounts", table: "orders", column: "total_cents", factor: 0.8, count: 30, why: "" } },
  lose_ship_dates: { label: "Blank out 25 shipping dates", sabotage: { operator: "null_out_values", table: "orders", column: "shipped_at", count: 25, why: "" } },
  drop_newest_day: { label: "Lose the newest day of orders", sabotage: { operator: "drop_newest_day", table: "orders", column: "placed_at", why: "" } },
} as const satisfies Record<string, { label: string; sabotage: Sabotage }>;
export type DemoDamage = keyof typeof DEMO_DAMAGE;

/** Everything needed to make the same sample backup again, for example after a restart. */
export const recipeSchema = z.object({
  seed: z.number().int(),
  as_of: z.iso.datetime(),
  damage: z.enum(Object.keys(DEMO_DAMAGE) as [DemoDamage, ...DemoDamage[]]).nullable(),
});
export type Recipe = z.infer<typeof recipeSchema>;

export async function cook(scratch: Scratch, r: Recipe, file: string): Promise<DumpMeta> {
  const { damage } = r;
  return makeShopDump(scratch, {
    seed: r.seed, asOf: new Date(r.as_of), file, source: `sample shop, seed ${r.seed}, ${damage ?? "healthy"}`,
    ...(damage ? { mutate: async (db: string) => {
      const profile = await withClient(db, "hollow_restore", readProfile);
      const result = await applySabotage(db, { ...DEMO_DAMAGE[damage].sabotage, id: damage, seed: 7 }, profile);
      if (result.changed === 0) throw new Error(`The damage was not applied: ${result.error ?? "no rows changed"}`);
    } } : {}),
  });
}
