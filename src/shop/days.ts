import type { Baseline } from "../engine/learn.ts";
import { Scratch } from "../pg/scratch.ts";
import { makeShopDump } from "./load.ts";

/** Healthy days, besides the baselines, that every shop rule must pass before it is accepted. */
export const VALIDATION_DAYS = "2026-10-05,2026-10-18,2026-11-02,2026-11-11,2026-11-20,2026-11-29,2026-12-05,2026-12-14,2026-12-17,2026-12-22,2026-12-24,2026-12-26";

export async function shopBackups(seed: number, days: string[]): Promise<Baseline[]> {
  const out: Baseline[] = [];
  for (const day of days) {
    const backupTime = new Date(`${day}T02:30:00Z`);
    const file = `.work/healthy-${seed}-${day}.dump`;
    await makeShopDump(new Scratch(), { seed, asOf: backupTime, file });
    out.push({ file, backupTime });
  }
  return out;
}
