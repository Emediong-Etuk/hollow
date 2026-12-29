/** Published numbers. They are read from the saved result files when the site is built, and never typed in by hand. */
import type { LearnSummary, ModelCallRow, Run, SabotageRow } from "./api.ts";

export const REPO = "https://github.com/Emediong-Etuk/hollow";
export const fileUrl = (path: string) => `${REPO}/blob/main/${path}`;
/** Fill in the two links to show the videos. While a link is empty, its slot is hidden. */
export const VIDEOS = [
  { title: "Pitch video", url: "" },
  { title: "Technical walkthrough", url: "" },
].filter((v) => v.url);

interface Score { caught: number; damaged: number; caught_not_in_saboteur_list: number; not_in_saboteur_list: number; false_alarms: number; healthy: number; could_not_verify: number; median_ms: number; slowest_ms: number }
export interface Evaluation {
  run_at: string; set: number; rule_set: { version: number }; hollow: Score; row_count: Score;
  cases: { id: string; title: string; damaged: boolean; hollow: { verdict: string }; row_count: { verdict: string } }[];
}
const newest = <T,>(files: Record<string, T>): [string, T] => {
  const e = Object.entries(files).sort(([a], [b]) => a.localeCompare(b)).at(-1)!;
  return [e[0].replace("../../", ""), e[1]];
};
export const [evalFile, evaluation] = newest(import.meta.glob<Evaluation>("../../eval/results/set-*.json", { eager: true, import: "default" }));

interface LearnFile extends LearnSummary {
  started_at: string; ms: number;
  sabotages: { sabotage: { id: string }; description: string; round: number; rows_changed: number; valid: boolean; invalid_reason?: string; caught_by_rules: string[]; caught_by_builtins: string[] }[];
  model_calls: (Omit<ModelCallRow, "target"> & { role: string })[];
}
const [learnFile, loadLearning] = newest(import.meta.glob<LearnFile>("../../runs/learn-2*.json", { import: "default" }));
/** The latest saved learning run on the sample shop, in the same shape as a live one. */
export async function recordedLearning(): Promise<Run> {
  const f = await loadLearning();
  return {
    id: "recorded", recorded_file: learnFile, kind: "learn", database_id: "shop", triggered_by: "command line", status: "done", verdict: null, reasons: null, warnings: null, ahead: 0, restarts: 0,
    row_count_check: null, repairs: null, summary: f, queued_at: f.started_at, started_at: f.started_at, finished_at: new Date(Date.parse(f.started_at) + f.ms).toISOString(),
    backup_time: null, bytes: null, file_sha256: null, recipe: null, rule_set_version: null, caught: null, valid: null, steps: [], checks: [],
    sabotages: f.sabotages.map(({ sabotage, ...s }): SabotageRow => ({ ...s, sabotage_key: sabotage.id })),
    model_calls: f.model_calls.map(({ role, ...m }) => ({ ...m, target: role })),
  };
}
