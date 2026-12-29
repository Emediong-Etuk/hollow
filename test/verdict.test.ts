import { describe, expect, it } from "vitest";
import { nightlyOutcome } from "../src/cli/nightly-outcome.ts";
import { decideVerdict, type CheckOutcome, type VerdictInput } from "../src/engine/verdict.ts";

const check = (o: Partial<CheckOutcome> = {}): CheckOutcome => ({ id: "c", title: "A check", kind: "proven", outcome: "pass", ...o });
const input = (o: Partial<VerdictInput> = {}): VerdictInput => ({
  archive: "ok", restore: "ok", checks: [check(), check({ kind: "builtin" })], expectedChecks: 2, mutation: { caught: 8, valid: 10 }, ...o,
});
const verdict = (o: Partial<VerdictInput>) => decideVerdict(input(o)).verdict;

describe("SAFE", () => {
  it("needs a restore, every check passing and a score of at least 80%", () => expect(verdict({})).toBe("SAFE"));
  it("accepts a check that does not apply", () => expect(verdict({ checks: [check(), check({ kind: "builtin", outcome: "not_applicable" })] })).toBe("SAFE"));
  it("does not count a check that does not apply as passed", () =>
    expect(decideVerdict(input({ checks: [check(), check({ kind: "builtin", outcome: "not_applicable" })] })).reasons[0]).toMatch(/^The backup restored and 1 checks? passed\. 1 check did not apply\./));
});

describe("HOLLOW", () => {
  it("when the archive is unreadable", () => expect(verdict({ archive: "unreadable", restore: "not_run", checks: [] })).toBe("HOLLOW"));
  it("when the contents stop the restore", () => expect(verdict({ restore: "failed_by_contents", checks: [] })).toBe("HOLLOW"));
  it.each(["builtin", "proven"] as const)("when a %s check fails", (kind) => expect(verdict({ checks: [check(), check({ kind, outcome: "fail" })] })).toBe("HOLLOW"));
  it("even if another check timed out", () => expect(verdict({ checks: [check({ outcome: "fail" }), check({ outcome: "timeout" })] })).toBe("HOLLOW"));
  it("even if the drill was interrupted afterwards", () => expect(verdict({ checks: [check({ outcome: "fail" })], interrupted: "stopped" })).toBe("HOLLOW"));
  it("even if the mutation score is too low", () => expect(verdict({ checks: [check({ outcome: "fail" }), check()], mutation: { caught: 0, valid: 10 } })).toBe("HOLLOW"));
});

describe("COULD NOT VERIFY", () => {
  it.each([
    ["the restore failed on our side", { restore: "failed_on_our_side", checks: [] }],
    ["the restore never ran", { restore: "not_run", checks: [] }],
    ["the archive was never inspected", { archive: "not_checked" }],
    ["the drill was interrupted", { interrupted: "The scratch database went away." }],
    ["a check timed out", { checks: [check(), check({ outcome: "timeout" })] }],
    ["a check errored", { checks: [check(), check({ outcome: "error" })] }],
    ["an unproven rule errored", { checks: [check(), check({ kind: "unproven", outcome: "error" })] }],
    ["a check is missing", { checks: [check()] }],
    ["the score is below 80%", { mutation: { caught: 79, valid: 100 } }],
    ["the rules were never tested", { mutation: null }],
    ["there were no valid sabotages", { mutation: { caught: 0, valid: 0 } }],
  ] as [string, Partial<VerdictInput>][])("when %s", (_name, o) => {
    const r = decideVerdict(input(o));
    expect(r.verdict).toBe("COULD_NOT_VERIFY");
    expect(r.reasons.length).toBeGreaterThan(0);
  });
  it("when an unproven rule fails, with a warning", () => {
    const r = decideVerdict(input({ checks: [check(), check({ kind: "unproven", outcome: "fail" })] }));
    expect(r.verdict).toBe("COULD_NOT_VERIFY");
    expect(r.warnings).toHaveLength(1);
  });
});

describe("the nightly job", () => {
  const none = ["No rules have been learned for this database yet."];
  it("passes only on SAFE", () => {
    expect(nightlyOutcome({ verdict: "SAFE", reasons: [] }, false)).toBe("pass");
    for (const v of ["HOLLOW", "COULD_NOT_VERIFY"]) expect(nightlyOutcome({ verdict: v, reasons: none }, false)).toBe("fail");
  });
  it("warns about a database with no rules yet only when asked, and never hides anything else", () => {
    expect(nightlyOutcome({ verdict: "COULD_NOT_VERIFY", reasons: none }, true)).toBe("warn");
    expect(nightlyOutcome({ verdict: "HOLLOW", reasons: none }, true)).toBe("fail");
    expect(nightlyOutcome({ verdict: "COULD_NOT_VERIFY", reasons: ["The disk is full."] }, true)).toBe("fail");
    expect(nightlyOutcome({ verdict: "COULD_NOT_VERIFY", reasons: [...none, "The disk is full."] }, true)).toBe("fail");
  });
});
