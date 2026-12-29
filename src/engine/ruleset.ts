import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Rule } from "./rules.ts";
import type { Profile } from "./profile.ts";
import { isTemporal } from "./profile.ts";

/** What a healthy copy of this database looks like, for the built-in checks. */
export interface Expectations {
  tables: string[];
  non_empty_tables: string[];
  row_counts: Record<string, number>;
  constraints: string[];
  indexes: string[];
  time_columns: { table: string; column: string }[];
  /** How old the newest record may be, compared with the backup time. */
  max_age_hours: number;
}
export interface FrozenRule extends Rule {
  /** Proven means it caught at least one sabotage while passing on every healthy baseline. */
  proven: boolean;
  caught: number;
}
export interface RuleSet {
  database: string;
  version: number;
  created_at: string;
  mutation: { caught: number; valid: number; caught_by_rules: number };
  expectations: Expectations;
  rules: FrozenRule[];
  sha256: string;
}

const canonical = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`).join(",")}}`;
  }
  return JSON.stringify(v);
};

export function freeze(rs: Omit<RuleSet, "sha256">): RuleSet {
  return { ...rs, sha256: createHash("sha256").update(canonical(rs)).digest("hex") };
}

export function verifyRuleSet(rs: RuleSet): RuleSet {
  const { sha256, ...rest } = rs;
  if (freeze(rest).sha256 !== sha256) throw new Error("The rule set does not match its SHA-256 hash. It was changed after it was frozen.");
  return rs;
}

export const loadRuleSet = async (path: string | URL): Promise<RuleSet> => verifyRuleSet(JSON.parse(await readFile(path, "utf8")) as RuleSet);

/** Expectations come from the baselines. A table that was ever empty in one may be empty again. */
export function buildExpectations(baselines: Profile[], maxAgeHours: number): Expectations {
  const last = baselines.at(-1)!;
  return {
    tables: last.tables.map((t) => t.name),
    non_empty_tables: last.tables.map((t) => t.name).filter((n) => baselines.every((b) => (b.tables.find((t) => t.name === n)?.rows ?? 0) > 0)),
    row_counts: Object.fromEntries(last.tables.map((t) => [t.name, t.rows])),
    constraints: last.constraints,
    indexes: last.indexes,
    time_columns: last.tables.flatMap((t) => t.columns.filter((c) => isTemporal(c.type)).map((c) => ({ table: t.name, column: c.name }))),
    max_age_hours: maxAgeHours,
  };
}

