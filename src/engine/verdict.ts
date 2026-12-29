export type Verdict = "SAFE" | "HOLLOW" | "COULD_NOT_VERIFY";

/** Below this, the rules have not shown that they can catch damage, so a clean pass means little. */
export const MIN_MUTATION_SCORE = 0.8;

export interface CheckOutcome {
  id: string;
  title: string;
  /** Built-in checks are code. A proven rule has caught sabotage. An unproven rule has caught nothing yet. */
  kind: "builtin" | "proven" | "unproven";
  outcome: "pass" | "fail" | "error" | "timeout" | "not_applicable";
  detail?: string;
}
export interface VerdictInput {
  archive: "ok" | "unreadable" | "not_checked";
  restore: "ok" | "failed_by_contents" | "failed_on_our_side" | "not_run";
  /** What went wrong while reading or restoring, in plain English. */
  problem?: string;
  /** Why the drill stopped early through no fault of the backup, if it did. */
  interrupted?: string;
  checks: CheckOutcome[];
  expectedChecks: number;
  mutation: { caught: number; valid: number } | null;
}
export interface VerdictResult {
  verdict: Verdict;
  reasons: string[];
  warnings: string[];
}

/** The only place a verdict is made. Pure code: no model, no database, no clock. */
export function decideVerdict(i: VerdictInput): VerdictResult {
  const warnings = i.checks
    .filter((c) => c.kind === "unproven" && c.outcome === "fail")
    .map((c) => `Unproven rule failed and needs review: ${c.title}`);

  // Evidence that the backup is bad outranks any problem on our side.
  const bad: string[] = [];
  if (i.archive === "unreadable") bad.push(i.problem ?? "The backup file cannot be read.");
  if (i.restore === "failed_by_contents") bad.push(i.problem ?? "The backup cannot be restored because of what is in it.");
  for (const c of i.checks) if (c.kind !== "unproven" && c.outcome === "fail") bad.push(c.detail ? `${c.title}: ${c.detail}` : c.title);
  if (bad.length > 0) return { verdict: "HOLLOW", reasons: bad, warnings };

  const unsure: string[] = [];
  if (i.interrupted) unsure.push(i.interrupted);
  if (i.archive === "not_checked") unsure.push("The backup file was never inspected.");
  if (i.restore === "failed_on_our_side") unsure.push(i.problem ?? "The restore failed because of a problem on our side.");
  if (i.restore === "not_run") unsure.push("The backup was never restored.");
  for (const c of i.checks) {
    if (c.outcome === "timeout") unsure.push(`A check ran out of time: ${c.title}`);
    if (c.outcome === "error") unsure.push(`A check could not run: ${c.title}`);
  }
  if (i.checks.length < i.expectedChecks) unsure.push(`Only ${i.checks.length} of ${i.expectedChecks} checks ran.`);
  if (!i.mutation || i.mutation.valid === 0) {
    unsure.push("The rules for this database have not been tested against sabotage.");
  } else if (i.mutation.caught < i.mutation.valid * MIN_MUTATION_SCORE) {
    unsure.push(`The checks caught only ${i.mutation.caught} of ${i.mutation.valid} test sabotages, below the 80% needed.`);
  }
  if (warnings.length > 0) unsure.push("An unproven rule failed, so a person needs to look.");
  if (unsure.length > 0) return { verdict: "COULD_NOT_VERIFY", reasons: unsure, warnings };

  const skipped = i.checks.filter((c) => c.outcome === "not_applicable").length;
  const passed = i.checks.length - skipped;
  return {
    verdict: "SAFE",
    reasons: [`The backup restored and ${skipped ? `${passed} ${passed === 1 ? "check" : "checks"} passed. ${skipped === 1 ? "1 check" : `${skipped} checks`} did not apply.` : `all ${passed} checks passed.`} These checks caught ${i.mutation!.caught} of ${i.mutation!.valid} test sabotages.`],
    warnings,
  };
}
