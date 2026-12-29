import type pg from "pg";
import { quoteIdent } from "../pg/scratch.ts";

/**
 * A description of a restored database that is safe to show to a model: shapes and ranges, never rows.
 * Text values appear only for low-variety columns whose names do not suggest personal or free text.
 */
export interface ColumnProfile {
  name: string;
  type: string;
  nullable: boolean;
  null_rate: number;
  min?: string;
  max?: string;
  values?: string[];
}
export interface ForeignKey { table: string; column: string; ref_table: string; ref_column: string }
export interface TableProfile {
  name: string;
  rows: number;
  primary_key: string[];
  columns: ColumnProfile[];
}
export interface Profile {
  tables: TableProfile[];
  foreign_keys: ForeignKey[];
  constraints: string[];
  indexes: string[];
}

const PRIVATE_NAME = /(name|mail|phone|mobile|address|street|city|zip|postcode|note|comment|description|reason|message|text|body|title|token|secret|password|hash|\bip\b|_ip$|url|error|detail|prompt|answer|plain|reasoning|sql)/i;
const SAFE_VALUE = /^[\p{L}\p{N} _.:/-]{1,40}$/u;
const MAX_VALUES = 12;

const NUMERIC = new Set(["smallint", "integer", "bigint", "numeric", "real", "double precision"]);
const TEMPORAL = new Set(["date", "timestamp with time zone", "timestamp without time zone"]);

export const isNumeric = (type: string): boolean => NUMERIC.has(type) || type.startsWith("numeric");
export const isTemporal = (type: string): boolean => TEMPORAL.has(type) || type.startsWith("timestamp");

export async function readProfile(c: pg.Client): Promise<Profile> {
  const cols = await c.query<{ table: string; column: string; type: string; nullable: boolean }>(`
    SELECT t.relname AS table, a.attname AS column, format_type(a.atttypid, a.atttypmod) AS type, NOT a.attnotnull AS nullable
    FROM pg_class t JOIN pg_attribute a ON a.attrelid = t.oid
    WHERE t.relnamespace = 'public'::regnamespace AND t.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped
    ORDER BY t.relname, a.attnum`);
  const cons = await c.query<{ table: string; name: string; type: string; def: string; cols: string[]; ref_table: string | null; ref_cols: string[] | null }>(`
    SELECT t.relname AS table, k.conname AS name, k.contype AS type, pg_get_constraintdef(k.oid) AS def,
      ARRAY(SELECT a.attname::text FROM unnest(k.conkey) WITH ORDINALITY u(n, i) JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = u.n ORDER BY u.i) AS cols,
      f.relname AS ref_table,
      ARRAY(SELECT a.attname::text FROM unnest(k.confkey) WITH ORDINALITY u(n, i) JOIN pg_attribute a ON a.attrelid = k.confrelid AND a.attnum = u.n ORDER BY u.i) AS ref_cols
    FROM pg_constraint k JOIN pg_class t ON t.oid = k.conrelid LEFT JOIN pg_class f ON f.oid = k.confrelid
    WHERE t.relnamespace = 'public'::regnamespace AND k.contype IN ('p', 'f', 'u', 'c')
    ORDER BY t.relname, k.conname`);
  const idx = await c.query<{ name: string }>(
    `SELECT indexrelid::regclass::text AS name FROM pg_index i JOIN pg_class t ON t.oid = i.indrelid
     WHERE t.relnamespace = 'public'::regnamespace AND i.indisvalid ORDER BY 1`);

  const tables = new Map<string, TableProfile>();
  for (const r of cols.rows) {
    let t = tables.get(r.table);
    if (!t) tables.set(r.table, (t = { name: r.table, rows: 0, primary_key: [], columns: [] }));
    t.columns.push({ name: r.column, type: r.type, nullable: r.nullable, null_rate: 0 });
  }
  for (const k of cons.rows) if (k.type === "p") tables.get(k.table)!.primary_key = k.cols;

  for (const t of tables.values()) {
    const q = quoteIdent(t.name);
    const parts = t.columns.map((col, i) => {
      const id = quoteIdent(col.name);
      const range = isNumeric(col.type) || isTemporal(col.type);
      return `count(${id}) AS n${i}, ${range ? `min(${id})::text` : "NULL"} AS lo${i}, ${range ? `max(${id})::text` : "NULL"} AS hi${i}`;
    });
    const row = (await c.query<Record<string, string | number | null>>(`SELECT count(*) AS total, ${parts.join(", ")} FROM ${q}`)).rows[0]!;
    t.rows = row.total as number;
    for (const [i, col] of t.columns.entries()) {
      col.null_rate = t.rows === 0 ? 0 : Math.round((1 - (row[`n${i}`] as number) / t.rows) * 1000) / 1000;
      if (row[`lo${i}`] != null) {
        col.min = row[`lo${i}`] as string;
        col.max = row[`hi${i}`] as string;
      }
      if ((col.type === "text" || col.type.startsWith("character")) && !PRIVATE_NAME.test(col.name)) {
        const vals = await c.query<{ v: string }>(
          `SELECT DISTINCT ${quoteIdent(col.name)} AS v FROM ${q} WHERE ${quoteIdent(col.name)} IS NOT NULL ORDER BY 1 LIMIT ${MAX_VALUES + 1}`);
        // A column where almost every row differs is an identifier, not a status.
        if (vals.rows.length <= MAX_VALUES && vals.rows.length * 2 <= Math.max(t.rows, 2) && vals.rows.every((x) => SAFE_VALUE.test(x.v))) {
          col.values = vals.rows.map((x) => x.v);
        }
      }
    }
  }
  return {
    tables: [...tables.values()],
    foreign_keys: cons.rows
      .filter((k) => k.type === "f" && k.cols.length === 1)
      .map((k) => ({ table: k.table, column: k.cols[0]!, ref_table: k.ref_table!, ref_column: k.ref_cols![0]! })),
    constraints: cons.rows.map((k) => `${k.table}.${k.name}: ${k.def}`),
    indexes: idx.rows.map((x) => x.name),
  };
}
