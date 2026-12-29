import type { DrillReport } from "./drill.ts";

/**
 * The simple check Hollow is compared with: the restore succeeded, and every table has the number of rows
 * that were counted when the backup was made.
 */
export interface RowCountResult { passed: boolean | null; reason: string; expected: Record<string, number> | null; actual: Record<string, number> | null }

export function rowCountCheck(r: Pick<DrillReport, "row_counts" | "steps">, expected: Record<string, number> | null): RowCountResult {
  const actual = r.row_counts;
  const failedStep = r.steps.find((s) => (s.name === "inspect" || s.name === "restore") && s.status !== "ok");
  if (!actual) {
    // If our own server failed, the simple check would not have learned anything either.
    const ours = !failedStep || failedStep.status === "error";
    return { passed: ours ? null : false, reason: ours ? "The restore did not finish on our side." : "The backup did not restore.", expected, actual };
  }
  if (!expected) return { passed: null, reason: "No row counts were recorded when this backup was made.", expected, actual };
  const wrong = Object.keys(expected).filter((t) => actual[t] !== expected[t]);
  return wrong.length > 0
    ? { passed: false, reason: `Row counts differ: ${wrong.map((t) => `${t} ${expected[t]} expected, ${actual[t] ?? 0} found`).join("; ")}`, expected, actual }
    : { passed: true, reason: "It restored, and every row count matches.", expected, actual };
}
