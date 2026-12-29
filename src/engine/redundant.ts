import { parse } from "libpg-query";
import type { Profile } from "./profile.ts";

type N = Record<string, any>; // Parse trees are deeply optional, so typing them adds noise, not safety.

const col = (n: N | undefined): string[] => (n?.ColumnRef?.fields ?? []).map((f: N) => f.String?.sval ?? "*");

/**
 * Spots rules that only repeat something the database already enforces, such as "a NOT NULL column is not null"
 * or "every payment points at a real order". They can never fail, so they would pad the list.
 * It recognises the common shapes only. Anything it misses still has to prove itself against sabotage.
 */
export async function repeatsConstraint(sql: string, p: Profile): Promise<string | null> {
  const s = ((await parse(sql)) as unknown as { stmts: N[] }).stmts[0]?.stmt?.SelectStmt as N | undefined;
  if (!s || s.withClause || s.op !== "SETOP_NONE" || s.fromClause?.length !== 1) return null;
  const from = s.fromClause[0] as N;
  const table = (rv: N | undefined) => p.tables.find((t) => t.name === rv?.relname);

  if (from.RangeVar) {
    const t = table(from.RangeVar);
    const test = s.whereClause?.NullTest;
    if (t && test?.nulltesttype === "IS_NULL" && !s.havingClause) {
      const name = col(test.arg).at(-1);
      if (t.columns.find((c) => c.name === name)?.nullable === false) return `${t.name}.${name} is already NOT NULL`;
    }
    if (t && !s.whereClause && s.havingClause && s.groupClause?.length === 1) {
      const name = col(s.groupClause[0]).at(-1);
      const having = s.havingClause.A_Expr;
      const countsRows = having?.lexpr?.FuncCall?.funcname?.at(-1)?.String?.sval === "count" && having?.name?.[0]?.String?.sval === ">";
      const unique = p.constraints.some((c) => c.startsWith(`${t.name}.`) && new RegExp(`: (UNIQUE|PRIMARY KEY) \\("?${name}"?\\)`).test(c));
      if (countsRows && unique) return `${t.name}.${name} is already unique`;
    }
  }
  const j = from.JoinExpr;
  if (j?.jointype === "JOIN_LEFT" && j.larg?.RangeVar && j.rarg?.RangeVar) {
    const [child, parent] = [table(j.larg.RangeVar), table(j.rarg.RangeVar)];
    const test = s.whereClause?.NullTest;
    const eq = j.quals?.A_Expr;
    if (child && parent && test?.nulltesttype === "IS_NULL" && eq?.name?.[0]?.String?.sval === "=") {
      const cols = [col(eq.lexpr).at(-1), col(eq.rexpr).at(-1)];
      const fk = p.foreign_keys.find((f) => f.table === child.name && f.ref_table === parent.name && cols.includes(f.column) && cols.includes(f.ref_column));
      const alias = j.rarg.RangeVar.alias?.aliasname ?? parent.name;
      if (fk && col(test.arg)[0] === alias) return `${child.name}.${fk.column} already has a foreign key to ${parent.name}`;
    }
  }
  return null;
}
