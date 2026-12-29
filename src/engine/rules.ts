import type pg from "pg";
import { config } from "../config.ts";
import { errorMessage } from "../errors.ts";
import { connect } from "../pg/scratch.ts";
import { checkRuleSql } from "./sql-gate.ts";

export type Severity = "low" | "medium" | "high";
export interface Rule {
  id: string;
  title: string;
  plain_english: string;
  tables: string[];
  sql: string;
  severity: Severity;
  reasoning: string;
}
/** A rule finds the rows that break it, so zero rows is a pass. */
export interface RuleResult {
  rule_id: string;
  outcome: "pass" | "fail" | "error" | "timeout";
  violations: number;
  /** A sample of the offending rows, for the report. Never sent to a model. */
  rows: Record<string, unknown>[];
  ms: number;
  error?: string;
}

const ROW_LIMIT = 50;

export async function runRule(c: pg.Client, rule: Pick<Rule, "id" | "sql">, tables: readonly string[], timeoutMs: number = config.ruleTimeoutMs): Promise<RuleResult> {
  const t0 = performance.now();
  const base = { rule_id: rule.id, violations: 0, rows: [] as Record<string, unknown>[] };
  const ms = () => Math.round(performance.now() - t0);
  try {
    // Checked every time it runs, not only when it was written: a rule file could have been edited.
    const sql = await checkRuleSql(rule.sql, tables);
    await c.query("BEGIN READ ONLY");
    await c.query(`SET LOCAL statement_timeout = ${Math.floor(timeoutMs)}`);
    // The newline stops a trailing comment from swallowing the bracket.
    const violations = (await c.query<{ n: number }>(`SELECT count(*) AS n FROM (${sql}\n) AS broken`)).rows[0]!.n;
    const rows = violations === 0 ? [] : (await c.query<Record<string, unknown>>(`SELECT * FROM (${sql}\n) AS broken LIMIT ${ROW_LIMIT}`)).rows;
    return { ...base, outcome: violations === 0 ? "pass" : "fail", violations, rows, ms: ms() };
  } catch (e) {
    const timeout = (e as { code?: string }).code === "57014";
    return { ...base, outcome: timeout ? "timeout" : "error", ms: ms(), error: timeout ? `Stopped after ${timeoutMs} ms` : errorMessage(e) };
  } finally {
    await c.query("ROLLBACK").catch(() => {});
  }
}

export async function runRules(database: string, rules: readonly Pick<Rule, "id" | "sql">[], tables: readonly string[]): Promise<RuleResult[]> {
  const c = await connect(database, "hollow_check");
  try {
    const out: RuleResult[] = [];
    for (const r of rules) out.push(await runRule(c, r, tables));
    return out;
  } finally {
    await c.end().catch(() => {});
  }
}
