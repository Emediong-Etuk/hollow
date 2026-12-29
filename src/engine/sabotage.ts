import { z } from "zod";
import type pg from "pg";
import { errorMessage } from "../errors.ts";
import { quoteIdent as q, withClient } from "../pg/scratch.ts";
import { isNumeric, isTemporal, type ForeignKey, type Profile } from "./profile.ts";

/** The Saboteur can only fill in these forms. Code turns them into SQL, so a model never writes an UPDATE. */
/** Sizes outside the allowed range are pulled to its edge. The edge is always a safe value. */
const clamp = (lo: number, hi: number) => z.number().transform((n) => Math.min(hi, Math.max(lo, n)));
const count = z.number().transform((n) => Math.min(500, Math.max(1, Math.round(n))));
const table = z.string().min(1).max(63);
const column = z.string().min(1).max(63);
const why = z.string().max(400).default("");

export const sabotageSchema = z.discriminatedUnion("operator", [
  z.object({ operator: z.literal("swap_foreign_keys"), table, column, count, why }),
  z.object({ operator: z.literal("delete_child_rows"), table, count, why }),
  z.object({ operator: z.literal("scale_amounts"), table, column, factor: clamp(0.01, 100), count, why }),
  z.object({ operator: z.literal("shift_timestamps"), table, column, hours: clamp(-87_600, 87_600), count, why }),
  z.object({ operator: z.literal("flip_status"), table, column, to: z.string().min(1).max(40), count, why }),
  z.object({ operator: z.literal("duplicate_rows"), table, count, why }),
  z.object({ operator: z.literal("null_out_values"), table, column, count, why }),
  z.object({ operator: z.literal("drop_newest_day"), table, column, why }),
]);
export type Sabotage = z.infer<typeof sabotageSchema>;
export type SeededSabotage = Sabotage & { id: string; seed: number };

/**
 * Two sabotages with the same key are the same kind of damage in the same place. The number of rows and the exact
 * size do not matter: counting "fail 28 payments" and "fail 30 payments" separately would distort the score.
 */
export function sabotageKey(s: Sabotage): string {
  const detail = s.operator === "flip_status" ? s.to : s.operator === "scale_amounts" ? (s.factor > 1 ? "up" : "down") : s.operator === "shift_timestamps" ? (s.hours > 0 ? "later" : "earlier") : "";
  return [s.operator, s.table, "column" in s ? s.column : "", detail].join("|");
}

export function describeSabotage(s: Sabotage): string {
  switch (s.operator) {
    case "swap_foreign_keys": return `Swap ${s.table}.${s.column} between ${s.count} rows`;
    case "delete_child_rows": return `Delete ${s.count} rows from ${s.table}`;
    case "scale_amounts": return `Multiply ${s.table}.${s.column} by ${s.factor} in ${s.count} rows`;
    case "shift_timestamps": return `Move ${s.table}.${s.column} by ${s.hours} hours in ${s.count} rows`;
    case "flip_status": return `Set ${s.table}.${s.column} to "${s.to}" in ${s.count} rows`;
    case "duplicate_rows": return `Duplicate ${s.count} rows of ${s.table}`;
    case "null_out_values": return `Blank out ${s.table}.${s.column} in ${s.count} rows`;
    case "drop_newest_day": return `Remove the newest day of ${s.table}`;
  }
}

/** Checks a sabotage against the real schema. Returns the reason it cannot be used, or null. */
export function sabotageProblem(s: Sabotage, p: Profile): string | null {
  const t = p.tables.find((x) => x.name === s.table);
  if (!t) return `There is no table "${s.table}".`;
  if (t.primary_key.length === 0) return `Table "${s.table}" has no primary key, so rows cannot be picked repeatably.`;
  if (s.operator === "delete_child_rows") {
    return p.foreign_keys.some((f) => f.table === s.table) ? null : `Table "${s.table}" has no parent table.`;
  }
  if (s.operator === "duplicate_rows") {
    const pk = t.columns.find((c) => c.name === t.primary_key[0]);
    return t.primary_key.length === 1 && pk && isNumeric(pk.type) ? null : `Table "${s.table}" does not have a single numeric ID.`;
  }
  const c = t.columns.find((x) => x.name === s.column);
  if (!c) return `There is no column "${s.table}.${s.column}".`;
  if (t.primary_key.includes(c.name)) return "Primary keys cannot be changed.";
  switch (s.operator) {
    case "swap_foreign_keys": return p.foreign_keys.some((f) => f.table === s.table && f.column === s.column) ? null : `"${s.table}.${s.column}" is not a foreign key.`;
    case "scale_amounts":
      if (p.foreign_keys.some((f) => f.table === s.table && f.column === s.column)) return "Foreign keys are not amounts.";
      return isNumeric(c.type) ? null : `"${s.table}.${s.column}" is not a number.`;
    case "shift_timestamps":
    case "drop_newest_day": return isTemporal(c.type) ? null : `"${s.table}.${s.column}" is not a date.`;
    case "flip_status": return c.values && Object.hasOwn(c.values, s.to) ? null : `"${s.to}" is not an existing value of "${s.table}.${s.column}".`;
    case "null_out_values": return c.nullable ? null : `"${s.table}.${s.column}" cannot be empty.`;
  }
}

/** Applies a sabotage to a scratch copy and returns how many rows changed. */
export async function applySabotage(database: string, s: SeededSabotage, p: Profile): Promise<{ changed: number; error?: string }> {
  const problem = sabotageProblem(s, p);
  if (problem) return { changed: 0, error: problem };
  try {
    return { changed: await withClient(database, "hollow_restore", (c) => apply(c, s, p)) };
  } catch (e) {
    return { changed: 0, error: errorMessage(e) };
  }
}

async function apply(c: pg.Client, s: SeededSabotage, p: Profile): Promise<number> {
  const t = p.tables.find((x) => x.name === s.table)!;
  const T = q(s.table);
  const key = t.primary_key.map((k) => `t.${q(k)}`);
  const join = t.primary_key.map((k) => `t.${q(k)} = pick.${q(k)}`).join(" AND ");
  // A seeded shuffle: the same seed always picks the same rows.
  const shuffle = `md5(concat_ws('|', ${key.join(", ")}) || '${s.seed}')`;
  const pick = (where: string, extra = "") =>
    `WITH pick AS (SELECT ${key.join(", ")}${extra} FROM ${T} t WHERE ${where} ORDER BY ${shuffle} LIMIT ${"count" in s ? s.count : 0})`;
  const changed = async (sql: string, params: unknown[] = []) => (await c.query(sql, params)).rowCount ?? 0;

  switch (s.operator) {
    case "swap_foreign_keys": {
      const col = q(s.column);
      // Each picked row takes the next picked row's parent, so row counts and the set of parents stay the same.
      return changed(`${pick(`t.${col} IS NOT NULL`, `, t.${col} AS v`)},
        ring AS (SELECT *, coalesce(lead(v) OVER w, first_value(v) OVER w) AS nv FROM pick WINDOW w AS (ORDER BY ${t.primary_key.map(q).join(", ")}))
        UPDATE ${T} t SET ${col} = pick.nv FROM ring AS pick WHERE ${join} AND t.${col} IS DISTINCT FROM pick.nv`);
    }
    case "delete_child_rows": {
      const free = childrenOf(p, s.table).map((f) => `NOT EXISTS (SELECT 1 FROM ${q(f.table)} ch WHERE ch.${q(f.column)} = t.${q(f.ref_column)})`);
      return changed(`${pick(free.join(" AND ") || "true")} DELETE FROM ${T} t USING pick WHERE ${join}`);
    }
    case "scale_amounts": {
      const col = q(s.column);
      const type = t.columns.find((x) => x.name === s.column)!.type;
      const next = `round((t.${col} * ${s.factor})::numeric)::${type}`;
      return changed(`${pick(`t.${col} IS DISTINCT FROM ${next}`)} UPDATE ${T} t SET ${col} = ${next} FROM pick WHERE ${join}`);
    }
    case "shift_timestamps": {
      const col = q(s.column);
      const type = t.columns.find((x) => x.name === s.column)!.type;
      return changed(`${pick(`t.${col} IS NOT NULL`)} UPDATE ${T} t SET ${col} = (t.${col} + make_interval(secs => $1))::${type} FROM pick WHERE ${join}`, [s.hours * 3600]);
    }
    case "flip_status": {
      const col = q(s.column);
      return changed(`${pick(`t.${col} IS DISTINCT FROM $1`)} UPDATE ${T} t SET ${col} = $1 FROM pick WHERE ${join}`, [s.to]);
    }
    case "null_out_values": {
      const col = q(s.column);
      return changed(`${pick(`t.${col} IS NOT NULL`)} UPDATE ${T} t SET ${col} = NULL FROM pick WHERE ${join}`);
    }
    case "duplicate_rows": {
      const pk = q(t.primary_key[0]!);
      const others = t.columns.map((x) => x.name).filter((n) => n !== t.primary_key[0]);
      return changed(`${pick("true")} INSERT INTO ${T} (${[pk, ...others.map(q)].join(", ")})
        SELECT (SELECT max(${pk}) FROM ${T}) + row_number() OVER (ORDER BY t.${pk}), ${others.map((n) => `t.${q(n)}`).join(", ")} FROM ${T} t JOIN pick ON ${join}`);
    }
    case "drop_newest_day": {
      const col = q(s.column);
      const day = (await c.query<{ d: string | null }>(`SELECT date_trunc('day', max(${col}))::text AS d FROM ${T}`)).rows[0]!.d;
      if (!day) return 0;
      await c.query("BEGIN");
      const n = await deleteCascade(c, p, s.table, `${col} >= '${day}'`, 0);
      await c.query("COMMIT");
      return n;
    }
  }
}

const childrenOf = (p: Profile, name: string): ForeignKey[] => p.foreign_keys.filter((f) => f.ref_table === name && f.table !== name);

/** Deletes the matching rows and everything that points at them. Returns the count for the first table. */
async function deleteCascade(c: pg.Client, p: Profile, name: string, where: string, depth: number): Promise<number> {
  if (depth > 6) throw new Error("Foreign keys are nested too deeply.");
  for (const f of childrenOf(p, name)) {
    await deleteCascade(c, p, f.table, `${q(f.column)} IN (SELECT ${q(f.ref_column)} FROM ${q(name)} WHERE ${where})`, depth + 1);
  }
  return (await c.query(`DELETE FROM ${q(name)} WHERE ${where}`)).rowCount ?? 0;
}

