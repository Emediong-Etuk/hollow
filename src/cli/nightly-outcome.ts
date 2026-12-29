import { NO_RULES_YET } from "../state/runner.ts";

/** How the nightly job should end. Only SAFE passes, with one exception that the workflow must ask for by name: a database that has no rules yet. */
export function nightlyOutcome(d: { verdict: string; reasons: string[] }, noRulesYet: boolean): "pass" | "warn" | "fail" {
  if (d.verdict === "SAFE") return "pass";
  return noRulesYet && d.verdict === "COULD_NOT_VERIFY" && d.reasons.length === 1 && d.reasons[0] === NO_RULES_YET ? "warn" : "fail";
}
