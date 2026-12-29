import type pg from "pg";
import { errorMessage } from "../errors.ts";
import { connect, quoteIdent } from "../pg/scratch.ts";
import { config } from "../config.ts";
import type { Expectations } from "./ruleset.ts";
import type { CheckOutcome } from "./verdict.ts";

/** Checks that apply to any database. Written in code, so they always count. */
export interface BuiltinContext {
  expected: Expectations;
  backupTime: Date;
  /** Row counts from the last healthy drill of this database, if there was one. */
  previousCounts: Record<string, number> | null;
}

/** Fewer rows than this share of last time counts as a sharp drop. Tiny tables are too noisy to judge. */
const DROP_LIMIT = 0.8;
const DROP_MIN_ROWS = 20;

type Finding = { outcome: "pass" | "fail" | "not_applicable"; detail?: string };
const listOr = (bad: string[], ok = "pass" as const): Finding => (bad.length ? { outcome: "fail", detail: bad.join("; ") } : { outcome: ok });

const CHECKS: { id: string; title: string; run: (c: pg.Client, x: BuiltinContext) => Promise<Finding> }[] = [
  {
    id: "builtin.tables", title: "Every expected table exists and holds data",
    run: async (c, { expected }) => {
      const present = await tableNames(c);
      const bad = expected.tables.filter((t) => !present.has(t)).map((t) => `table ${t} is missing`);
      for (const t of expected.non_empty_tables.filter((t) => present.has(t))) {
        const { rows } = await c.query(`SELECT 1 FROM ${quoteIdent(t)} LIMIT 1`);
        if (rows.length === 0) bad.push(`table ${t} is empty`);
      }
      return listOr(bad);
    },
  },
  {
    id: "builtin.freshness", title: "The newest record is recent enough for this backup",
    run: async (c, { expected, backupTime }) => {
      const present = await tableNames(c);
      let newest = 0;
      for (const { table, column } of expected.time_columns) {
        if (!present.has(table)) continue;
        // Records dated after the backup are ignored, or one wrong future date would hide a stale backup.
        const { rows } = await c.query<{ m: Date | null }>(
          `SELECT max(${quoteIdent(column)})::timestamptz AS m FROM ${quoteIdent(table)} WHERE ${quoteIdent(column)} <= $1::timestamptz`, [backupTime]);
        newest = Math.max(newest, rows[0]!.m?.getTime() ?? 0);
      }
      if (expected.time_columns.length === 0) return { outcome: "not_applicable", detail: "This database has no date columns." };
      if (newest === 0) return { outcome: "fail", detail: "no dated records at all" };
      const age = (backupTime.getTime() - newest) / 3_600_000;
      const text = `the newest record is ${age.toFixed(1)} hours older than the backup`;
      return age > expected.max_age_hours ? { outcome: "fail", detail: `${text}, and the limit is ${expected.max_age_hours}` } : { outcome: "pass", detail: text };
    },
  },
  {
    id: "builtin.row_drop", title: "Row counts have not dropped sharply since the last healthy backup",
    run: async (c, { previousCounts }) => {
      if (!previousCounts) return { outcome: "not_applicable", detail: "There is no earlier healthy backup to compare with." };
      const present = await tableNames(c);
      const bad: string[] = [];
      for (const [t, before] of Object.entries(previousCounts)) {
        if (before < DROP_MIN_ROWS || !present.has(t)) continue;
        const now = (await c.query<{ n: number }>(`SELECT count(*) AS n FROM ${quoteIdent(t)}`)).rows[0]!.n;
        if (now < before * DROP_LIMIT) bad.push(`${t} went from ${before} rows to ${now}`);
      }
      return listOr(bad);
    },
  },
  {
    id: "builtin.structure", title: "Expected constraints and indexes exist",
    run: async (c, { expected }) => {
      const cons = await c.query<{ d: string }>(
        `SELECT t.relname || '.' || k.conname || ': ' || pg_get_constraintdef(k.oid) AS d FROM pg_constraint k JOIN pg_class t ON t.oid = k.conrelid
         WHERE t.relnamespace = 'public'::regnamespace`);
      const idx = await c.query<{ d: string }>(
        `SELECT indexrelid::regclass::text AS d FROM pg_index i JOIN pg_class t ON t.oid = i.indrelid WHERE t.relnamespace = 'public'::regnamespace AND i.indisvalid`);
      const haveC = new Set(cons.rows.map((r) => r.d));
      const haveI = new Set(idx.rows.map((r) => r.d));
      return listOr([
        ...expected.constraints.filter((x) => !haveC.has(x)).map((x) => `constraint missing or changed: ${x}`),
        ...expected.indexes.filter((x) => !haveI.has(x)).map((x) => `index missing: ${x}`),
      ]);
    },
  },
  {
    id: "builtin.sequences", title: "ID counters are not behind the highest ID in use",
    run: async (c) => {
      const { rows } = await c.query<{ seq: string; tab: string; col: string }>(`
        SELECT s.oid::regclass::text AS seq, t.relname AS tab, a.attname AS col
        FROM pg_class s JOIN pg_depend d ON d.objid = s.oid AND d.classid = 'pg_class'::regclass AND d.deptype IN ('a', 'i')
        JOIN pg_class t ON t.oid = d.refobjid JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid
        WHERE s.relkind = 'S' AND t.relnamespace = 'public'::regnamespace`);
      const bad: string[] = [];
      for (const r of rows) {
        const q = await c.query<{ next: number; max: number | null }>(
          `SELECT (SELECT last_value + CASE WHEN is_called THEN 1 ELSE 0 END FROM ${r.seq}) AS next, (SELECT max(${quoteIdent(r.col)})::bigint FROM ${quoteIdent(r.tab)}) AS max`);
        const { next, max } = q.rows[0]!;
        if (max !== null && next <= max) bad.push(`${r.tab}.${r.col} would hand out ${next} next, but ${max} is already used`);
      }
      return listOr(bad);
    },
  },
];

export const BUILTIN_COUNT = CHECKS.length;

async function tableNames(c: pg.Client): Promise<Set<string>> {
  const { rows } = await c.query<{ n: string }>(`SELECT relname AS n FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p')`);
  return new Set(rows.map((r) => r.n));
}

export async function runBuiltins(database: string, x: BuiltinContext): Promise<CheckOutcome[]> {
  const c = await connect(database, "hollow_check");
  try {
    await c.query(`SET statement_timeout = ${config.ruleTimeoutMs}`);
    const out: CheckOutcome[] = [];
    for (const check of CHECKS) {
      const base = { id: check.id, title: check.title, kind: "builtin" as const };
      try {
        out.push({ ...base, ...(await check.run(c, x)) });
      } catch (e) {
        out.push({ ...base, outcome: (e as { code?: string }).code === "57014" ? "timeout" : "error", detail: errorMessage(e) });
      }
    }
    return out;
  } finally {
    await c.end().catch(() => {});
  }
}
