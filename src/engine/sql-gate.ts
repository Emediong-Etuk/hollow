import { parse } from "libpg-query";

/**
 * Decides whether AI-written SQL may run. It works on the real Postgres parse tree and uses allowlists:
 * any kind of node, function or type not named here is refused, so an unknown feature fails closed.
 */
export class SqlRejected extends Error {
  override name = "SqlRejected";
}

const NODES = new Set([
  "SelectStmt", "ResTarget", "ColumnRef", "A_Star", "A_Const", "A_Expr", "BoolExpr", "NullTest", "BooleanTest",
  "FuncCall", "TypeCast", "TypeName", "SubLink", "RangeVar", "JoinExpr", "RangeSubselect", "Alias", "CaseExpr", "CaseWhen",
  "CoalesceExpr", "MinMaxExpr", "SortBy", "WindowDef", "WithClause", "CommonTableExpr", "List", "String", "Integer",
  "Float", "Boolean", "RowExpr", "A_ArrayExpr", "GroupingSet",
]);
const FUNCTIONS = new Set([
  "count", "sum", "min", "max", "avg", "bool_and", "bool_or", "every", "array_agg", "string_agg",
  "abs", "round", "floor", "ceil", "ceiling", "trunc", "mod", "sign", "greatest", "least", "nullif", "coalesce",
  "date_trunc", "date_part", "extract", "age", "to_char", "make_interval", "timezone",
  "lower", "upper", "length", "char_length", "btrim", "ltrim", "rtrim", "substring", "substr", "left", "right", "position", "strpos", "replace", "concat", "split_part",
  "row_number", "rank", "dense_rank", "lag", "lead", "first_value", "last_value", "cardinality", "jsonb_typeof", "jsonb_array_length",
]);
const TYPES = new Set([
  "int2", "int4", "int8", "smallint", "integer", "bigint", "numeric", "decimal", "float4", "float8", "real", "text", "varchar", "bpchar",
  "bool", "boolean", "date", "timestamp", "timestamptz", "time", "interval", "uuid",
]);

type Node = Record<string, unknown>;
const isObj = (v: unknown): v is Node => typeof v === "object" && v !== null && !Array.isArray(v);
const names = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => ((x as { String?: { sval?: string } }).String?.sval ?? "?")) : []);

/** Returns the single SELECT statement, without its trailing semicolon, or throws SqlRejected. */
export async function checkRuleSql(sql: string, allowedTables: readonly string[]): Promise<string> {
  if (sql.length > 6000) throw new SqlRejected("The query is longer than 6000 characters.");
  let tree: { stmts?: { stmt?: Node; stmt_location?: number; stmt_len?: number }[] };
  try {
    tree = (await parse(sql)) as unknown as typeof tree;
  } catch (e) {
    throw new SqlRejected(`Does not parse: ${e instanceof Error ? e.message : e}`);
  }
  const stmts = tree.stmts ?? [];
  if (stmts.length !== 1) throw new SqlRejected(`Must be exactly one statement, found ${stmts.length}.`);
  const top = stmts[0]!;
  if (!isObj(top.stmt) || !("SelectStmt" in top.stmt)) throw new SqlRejected("Must be a SELECT.");

  const ctes = new Set<string>();
  const collect = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(collect);
    if (!isObj(v)) return;
    for (const [k, x] of Object.entries(v)) {
      if (k === "CommonTableExpr" && isObj(x)) ctes.add(String(x.ctename));
      collect(x);
    }
  };
  collect(top.stmt);

  const checkSelect = (s: Node) => {
    if (s.intoClause) throw new SqlRejected("SELECT INTO is not allowed.");
    if (s.lockingClause) throw new SqlRejected("Row locks are not allowed.");
  };
  const checkRange = (rv: Node) => {
    const name = String(rv.relname);
    if (rv.catalogname) throw new SqlRejected("Cross-database references are not allowed.");
    if (rv.schemaname && rv.schemaname !== "public") throw new SqlRejected(`Schema "${rv.schemaname}" is not allowed.`);
    if (!rv.schemaname && ctes.has(name)) return;
    if (!allowedTables.includes(name)) throw new SqlRejected(`Table "${name}" is not in the restored schema.`);
  };
  const checkName = (parts: string[], allowed: Set<string>, what: string) => {
    const name = parts.at(-1) ?? "?";
    if (parts.length > 2 || (parts.length === 2 && parts[0] !== "pg_catalog") || !allowed.has(name)) {
      throw new SqlRejected(`${what} "${parts.join(".")}" is not on the approved list.`);
    }
  };

  const visit = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(visit);
    if (!isObj(v)) return;
    for (const [k, x] of Object.entries(v)) {
      // Node tags start with a capital letter. Everything else is a field of the enclosing node.
      if (/^[A-Z]/.test(k) && !NODES.has(k)) throw new SqlRejected(`${k} is not allowed.`);
      if (isObj(x)) {
        if (k === "SelectStmt" || k === "larg" || k === "rarg") checkSelect(x);
        // Some fields hold a node without its tag, so check those by field name too.
        if (k === "RangeVar" || k === "relation") checkRange(x);
        // A rule must give the same answer whenever it runs, so it may not read the clock.
        if (k === "sval" && /^\s*(now|today|yesterday|tomorrow)\s*$/i.test(String(x.sval))) throw new SqlRejected("Rules may not use the current time.");
        if (k === "FuncCall") checkName(names(x.funcname), FUNCTIONS, "Function");
        if (k === "TypeName" || k === "typeName") checkName(names(x.names), TYPES, "Type");
      }
      visit(x);
    }
  };
  visit(top.stmt);

  // Offsets are in bytes. A zero length means "to the end".
  const bytes = Buffer.from(sql, "utf8");
  const from = top.stmt_location ?? 0;
  return bytes.subarray(from, top.stmt_len ? from + top.stmt_len : undefined).toString("utf8").trim().replace(/;\s*$/, "");
}
