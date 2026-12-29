import { stat } from "node:fs/promises";
import { errorMessage } from "../errors.ts";
import { Scratch, countRows, ensureRoles, grantReadOnly, withClient } from "../pg/scratch.ts";
import { pgRestoreList, sha256File } from "../pg/tools.ts";
import { BUILTIN_COUNT, runBuiltins } from "./builtins.ts";
import { diagnose, dropRoles, firstError, restoreWithRepairs, type AppliedRepair, type AskRestorer } from "./restore.ts";
import type { RuleSet } from "./ruleset.ts";
import { runRule, type RuleResult } from "./rules.ts";
import { decideVerdict, type CheckOutcome, type VerdictInput, type VerdictResult } from "./verdict.ts";

export type StepName = "receive" | "inspect" | "restore" | "checks" | "verdict" | "cleanup" | "learn";
export interface Step {
  name: StepName;
  status: "ok" | "problem" | "error";
  started_at: string;
  ms: number;
  summary: string;
  detail?: unknown;
}
export interface DrillReport extends VerdictResult {
  database: string;
  rule_set: { version: number; sha256: string };
  file: { sha256: string; bytes: number };
  backup_time: string;
  started_at: string;
  ms: number;
  steps: Step[];
  repairs: AppliedRepair[];
  checks: CheckOutcome[];
  rule_results: RuleResult[];
  row_counts: Record<string, number> | null;
  /** Time spent counting rows, which only the simple row-count check needs. */
  count_ms: number;
}
export interface DrillOptions {
  file: string;
  backupTime: Date;
  ruleSet: RuleSet;
  previousCounts: Record<string, number> | null;
  askRestorer?: AskRestorer;
  /** Called with each finished step, and awaited, so a step is saved before the next one starts. */
  onStep?: (s: Step) => Promise<void> | void;
}

/** Restores one backup, checks it and returns a verdict. Never throws for a bad backup or a scratch failure. */
export async function runDrill(o: DrillOptions): Promise<DrillReport> {
  const started = new Date();
  const steps: Step[] = [];
  const scratch = new Scratch();
  const { expectations, rules } = o.ruleSet;
  const v: VerdictInput = { archive: "not_checked", restore: "not_run", checks: [], expectedChecks: 1 + BUILTIN_COUNT + rules.length, mutation: o.ruleSet.mutation };
  const file = { sha256: "", bytes: 0 };
  let repairs: AppliedRepair[] = [];
  let roles: string[] = [];
  let ruleResults: RuleResult[] = [];
  let rowCounts: Record<string, number> | null = null;
  let countMs = 0;

  const step = async (name: StepName, fn: () => Promise<Pick<Step, "status" | "summary" | "detail">>) => {
    const t0 = performance.now();
    const started_at = new Date().toISOString();
    let r: Pick<Step, "status" | "summary" | "detail">;
    let failure: unknown;
    try {
      r = await fn();
    } catch (e) {
      failure = e;
      r = { status: "error", summary: errorMessage(e) };
    }
    const s: Step = { name, started_at, ms: Math.round(performance.now() - t0), ...r };
    steps.push(s);
    await o.onStep?.(s);
    if (failure) throw failure;
  };

  try {
    await step("receive", async () => {
      file.bytes = (await stat(o.file)).size;
      file.sha256 = await sha256File(o.file);
      return { status: "ok", summary: `Received ${file.bytes.toLocaleString("en")} bytes, backed up at ${o.backupTime.toISOString()}`, detail: file };
    });

    await step("inspect", async () => {
      const r = await pgRestoreList(o.file);
      if (r.timedOut) throw new Error("Reading the archive ran out of time.");
      if (r.code !== 0) {
        const d = diagnose(r.stderr);
        if (d.kind === "ours") throw new Error(d.reason);
        v.archive = "unreadable";
        v.problem = d.kind === "contents" ? d.reason : `The archive cannot be read: ${firstError(r.stderr)}`;
        return { status: "problem", summary: v.problem };
      }
      v.archive = "ok";
      const missing = compareContents(r.stdout, expectations.tables, expectations.non_empty_tables);
      v.checks.push({
        id: "builtin.archive", title: "The archive lists every expected table and its data", kind: "builtin",
        outcome: missing.length ? "fail" : "pass", ...(missing.length ? { detail: missing.join("; ") } : {}),
      });
      return missing.length ? { status: "problem", summary: missing.join("; ") } : { status: "ok", summary: `The archive lists all ${expectations.tables.length} expected tables` };
    });

    if (v.archive === "ok") {
      let database: string | undefined;
      await step("restore", async () => {
        await ensureRoles();
        const r = await restoreWithRepairs(scratch, o.file, o.askRestorer);
        v.restore = r.status;
        database = r.database;
        repairs = r.repairs;
        roles = r.createdRoles;
        if (r.reason) v.problem = r.reason;
        if (r.status !== "ok") return { status: r.status === "failed_by_contents" ? "problem" : "error", summary: r.reason ?? "The restore failed.", detail: { repairs } };
        await grantReadOnly(r.database!);
        const fixes = repairs.length ? ` after ${repairs.length} repair${repairs.length > 1 ? "s" : ""}` : "";
        return { status: "ok", summary: `Restored${fixes}`, detail: { repairs } };
      });

      if (database) {
        const db = database;
        await step("checks", async () => {
          v.checks.push(...(await runBuiltins(db, { expected: expectations, backupTime: o.backupTime, previousCounts: o.previousCounts })));
          await withClient(db, "hollow_check", async (c) => {
            for (const rule of rules) {
              const r = await runRule(c, rule, expectations.tables);
              ruleResults.push(r);
              const detail = r.outcome === "fail" ? r.violations === 1 ? "1 row breaks this rule" : `${r.violations} rows break this rule` : r.error;
              v.checks.push({ id: rule.id, title: rule.title, kind: rule.proven ? "proven" : "unproven", outcome: r.outcome, ...(detail ? { detail } : {}) });
            }
          });
          const t0 = performance.now();
          rowCounts = await withClient(db, "hollow_check", (c) => countRows(c, expectations.tables)).catch(() => null);
          countMs = Math.round(performance.now() - t0);
          const failed = v.checks.filter((c) => c.outcome === "fail").length;
          return { status: failed ? "problem" : "ok", summary: `${v.checks.length} checks ran, ${failed} failed` };
        });
      }
    }
  } catch (e) {
    v.interrupted = `The drill stopped early: ${errorMessage(e)}`;
  }

  const result = decideVerdict(v);
  await step("verdict", async () => ({ status: result.verdict === "SAFE" ? "ok" : "problem", summary: result.verdict, detail: result.reasons })).catch(() => {});

  // Runs whatever happened above. A failed clean-up is reported, but it does not change what we learned.
  await step("cleanup", async () => {
    await scratch.dropAll();
    await dropRoles(roles);
    return { status: "ok", summary: "Scratch databases removed" };
  }).catch(() => {});

  return {
    ...result, database: o.ruleSet.database, rule_set: { version: o.ruleSet.version, sha256: o.ruleSet.sha256 }, file, backup_time: o.backupTime.toISOString(),
    started_at: started.toISOString(), ms: Date.now() - started.getTime(), steps, repairs, checks: v.checks, rule_results: ruleResults, row_counts: rowCounts, count_ms: countMs,
  };
}

/** Compares the archive's own table of contents with what this database should hold. */
export function compareContents(toc: string, tables: string[], nonEmpty: string[]): string[] {
  const has = (kind: string, t: string) => new RegExp(`^\\d+; \\d+ \\d+ ${kind} public ${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} `, "m").test(toc);
  const missing = tables.filter((t) => !has("TABLE", t));
  return [
    ...missing.map((t) => `table ${t} is not in the backup`),
    ...nonEmpty.filter((t) => !missing.includes(t) && !has("TABLE DATA", t)).map((t) => `the data for table ${t} was left out of the backup`),
  ];
}
