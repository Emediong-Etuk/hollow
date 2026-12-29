import { askInspector, askSaboteur, makeRestorer } from "../agents/agents.ts";
import { ModelUnavailableError, errorMessage } from "../errors.ts";
import type { ModelClient } from "../llm/client.ts";
import { Scratch, ensureRoles, grantReadOnly, withClient } from "../pg/scratch.ts";
import { runBuiltins } from "./builtins.ts";
import { readProfile, summariseRows, type Profile } from "./profile.ts";
import { repeatsConstraint } from "./redundant.ts";
import { dropRoles, restoreWithRepairs } from "./restore.ts";
import { buildExpectations, freeze, type Expectations, type RuleSet } from "./ruleset.ts";
import { runRules, type Rule } from "./rules.ts";
import { applySabotage, describeSabotage, sabotageKey, type SeededSabotage } from "./sabotage.ts";
import { SqlRejected, checkRuleSql } from "./sql-gate.ts";

export interface Baseline { file: string; backupTime: Date }
export interface RejectedRule {
  rule: Rule;
  round: number;
  /** needs_human_review: it failed on a healthy baseline, so it is a bad rule or it found existing damage. */
  status: "needs_human_review" | "rejected";
  reason: string;
  /** Ranges and status counts of the healthy rows it flagged. Shown to the Inspector in place of the rows. */
  flagged_rows?: Record<string, string>;
}
export interface SabotageRecord {
  sabotage: SeededSabotage;
  description: string;
  round: number;
  rows_changed: number;
  valid: boolean;
  invalid_reason?: string;
  caught_by_rules: string[];
  caught_by_builtins: string[];
}
export interface RoundSummary { round: number; new_rules: number; new_sabotages: number; caught: number; valid: number; ms: number }
export interface LearnReport {
  started_at: string;
  ms: number;
  stopped_because: string;
  /** Null when learning could not produce a usable rule set. */
  rule_set: RuleSet | null;
  rejected_rules: RejectedRule[];
  sabotages: SabotageRecord[];
  rounds: RoundSummary[];
}
export interface LearnOptions {
  database: string;
  version: number;
  baselines: Baseline[];
  /** More healthy backups that every rule must also pass. The Inspector is not shown a profile of these. */
  validation?: Baseline[];
  maxAgeHours: number;
  client: ModelClient;
  maxRounds?: number;
  onEvent?: (text: string) => Promise<void> | void;
}

const DUPLICATE = "It is the same as an accepted rule.";
const FIRST_ROUND_FOCUS = [
  "amounts, totals, quantities and prices, and how they agree between tables",
  "statuses, dates, the order of events, copied values, and rows that must or must not have related rows",
];

/** Writes rules for one database, attacks them, and freezes the ones that hold up. */
export async function learn(o: LearnOptions): Promise<LearnReport> {
  const t0 = Date.now();
  const say = async (text: string) => { await o.onEvent?.(text); };
  const scratch = new Scratch();
  const roles: string[] = [];
  const accepted: Rule[] = [];
  const rejected: RejectedRule[] = [];
  const sabotages: SabotageRecord[] = [];
  const rounds: RoundSummary[] = [];
  let stopped = `Reached the limit of ${o.maxRounds ?? 3} rounds`;

  try {
    await ensureRoles();
    const dbs: string[] = [];
    const profiles: Profile[] = [];
    const everyHealthy = [...o.baselines, ...(o.validation ?? [])];
    for (const [i, b] of everyHealthy.entries()) {
      const r = await restoreWithRepairs(scratch, b.file, makeRestorer(o.client));
      roles.push(...r.createdRoles);
      if (r.status !== "ok") throw new Error(`Baseline ${b.file} did not restore: ${r.reason}`);
      await grantReadOnly(r.database!);
      dbs.push(r.database!);
      if (i < o.baselines.length) profiles.push(await withClient(r.database!, "hollow_check", readProfile));
    }
    const profile = profiles.at(-1)!;
    const healthy = dbs[o.baselines.length - 1]!;
    const backupTime = o.baselines.at(-1)!.backupTime;
    const expectations = buildExpectations(profiles, o.maxAgeHours);
    const tables = expectations.tables;
    await say(`Restored ${o.baselines.length} healthy baselines and ${dbs.length - o.baselines.length} more healthy backups to test rules on (${tables.length} tables, ${profile.tables.reduce((s, t) => s + t.rows, 0)} rows in the newest)`);

    const consider = async (rule: Rule, round: number): Promise<void> => {
      const reject = (status: RejectedRule["status"], reason: string, flagged_rows?: Record<string, string>) => {
        rejected.push({ rule, round, status, reason, ...(flagged_rows ? { flagged_rows } : {}) });
      };
      try {
        rule.sql = await checkRuleSql(rule.sql, tables);
      } catch (e) {
        if (!(e instanceof SqlRejected)) throw e;
        return reject("rejected", e.message);
      }
      if (accepted.some((a) => a.sql === rule.sql)) return reject("rejected", DUPLICATE);
      const repeat = await repeatsConstraint(rule.sql, profile);
      if (repeat) return reject("rejected", `It repeats a constraint: ${repeat}.`);
      for (const [i, db] of dbs.entries()) {
        const [res] = await runRules(db, [rule], tables);
        const day = everyHealthy[i]!.backupTime.toISOString().slice(0, 10);
        if (res!.outcome === "fail") return reject("needs_human_review", `It flagged ${res!.violations} rows in the healthy backup of ${day}.`, summariseRows(res!.rows, profile));
        if (res!.outcome !== "pass") return reject("rejected", `It could not run: ${res!.error}`);
      }
      const base = rule.id;
      for (let n = 2; accepted.some((a) => a.id === rule.id); n++) rule.id = `${base}_${n}`;
      accepted.push(rule);
    };

    /** Applies one sabotage to a fresh copy and runs the given rules on it. Repeatable, because the seed is saved. */
    const attack = async (rec: SabotageRecord, rules: Rule[], withBuiltins: boolean): Promise<void> => {
      const db = await scratch.create(healthy);
      try {
        const r = await applySabotage(db, rec.sabotage, profile);
        rec.rows_changed = r.changed;
        rec.valid = r.changed > 0;
        if (!rec.valid) {
          rec.invalid_reason = r.error ?? "It changed no rows.";
          return;
        }
        await grantReadOnly(db);
        for (const x of await runRules(db, rules, tables)) if (x.outcome === "fail") rec.caught_by_rules.push(x.rule_id);
        if (withBuiltins) {
          const checks = await runBuiltins(db, { expected: expectations, backupTime, previousCounts: expectations.row_counts });
          rec.caught_by_builtins = checks.filter((c) => c.outcome === "fail").map((c) => c.id);
        }
      } finally {
        await scratch.drop(db);
      }
    };

    const survivors = () => sabotages.filter((s) => s.valid && !isCaught(s));
    for (let round = 1; round <= (o.maxRounds ?? 3); round++) {
      const roundStart = Date.now();
      const rulesBefore = accepted.length;
      const caughtBefore = sabotages.filter(isCaught).length;
      try {
        const ask = async (focus: string, wanted: number) => {
          const start = accepted.length;
          const first = accepted.length + rejected.length === 0;
          const proposed = await askInspector(o.client, profile, focus, wanted, first ? undefined : {
            survivors: survivors().map((s) => ({ damage: s.description, why: s.sabotage.why, rows_changed: s.rows_changed })),
            // Exact repeats teach nothing, so they are left out.
            rejected: rejected.filter((r) => r.reason !== DUPLICATE).slice(-10).map((r) => ({ title: r.rule.title, sql: r.rule.sql, reason: r.reason, ...(r.flagged_rows ? { flagged_rows: r.flagged_rows } : {}) })),
            accepted: accepted.map((r) => ({ title: r.title, sql: r.sql })),
          });
          for (const rule of proposed) await consider(rule, round);
          const fresh = accepted.slice(start);
          await say(`Round ${round}: the Inspector proposed ${proposed.length} rules, ${fresh.length} are new and hold on every baseline`);
          // New rules face all the old damage too: that is how survivors get caught, and how rules become proven.
          if (fresh.length > 0) for (const s of sabotages) if (s.valid) await attack(s, fresh, false);
        };
        // Two calls a round at most. The second one learns from what happened to the first.
        if (round === 1) for (const f of FIRST_ROUND_FOCUS) await ask(f, 9);
        else {
          await ask("close the gaps listed under survivors", 8);
          if (survivors().length > 0) await ask("the survivors that are still not caught, and the rejected rules", 8);
        }

        const known = new Set(sabotages.map((s) => sabotageKey(s.sabotage)));
        const ideas = await askSaboteur(o.client, profile, accepted, sabotages.map((s) => s.description), round === 1 ? 14 : 10);
        for (const idea of ideas) {
          if (known.has(sabotageKey(idea))) continue;
          known.add(sabotageKey(idea));
          const n = sabotages.length + 1;
          const rec: SabotageRecord = {
            sabotage: { ...idea, id: `s${String(n).padStart(2, "0")}`, seed: 1000 + n }, description: describeSabotage(idea), round,
            rows_changed: 0, valid: false, caught_by_rules: [], caught_by_builtins: [],
          };
          sabotages.push(rec);
          await attack(rec, accepted, true);
          await say(`  ${rec.sabotage.id} ${rec.description}: ${!rec.valid ? `not valid (${rec.invalid_reason})` : isCaught(rec) ? "caught" : "NOT CAUGHT"}`);
        }
      } catch (e) {
        if (!(e instanceof ModelUnavailableError)) throw e;
        stopped = `Learning paused in round ${round}, because no model answered: ${e.message}`;
        await say(stopped);
        break;
      } finally {
        const valid = sabotages.filter((s) => s.valid);
        rounds.push({
          round, new_rules: accepted.length - rulesBefore, new_sabotages: sabotages.filter((s) => s.round === round).length,
          caught: valid.filter(isCaught).length, valid: valid.length, ms: Date.now() - roundStart,
        });
      }
      const r = rounds.at(-1)!;
      await say(`Round ${round}: ${r.caught} of ${r.valid} valid sabotages caught`);
      if (r.valid > 0 && r.caught === r.valid) {
        stopped = "Every valid sabotage was caught";
        break;
      }
      if (round > 1 && r.new_rules === 0 && r.caught === caughtBefore) {
        stopped = "The last round added nothing";
        break;
      }
    }

    const ruleSet = accepted.length > 0 && sabotages.some((s) => s.valid) ? freezeRules(o, accepted, sabotages, expectations) : null;
    return { started_at: new Date(t0).toISOString(), ms: Date.now() - t0, stopped_because: stopped, rule_set: ruleSet, rejected_rules: rejected, sabotages, rounds };
  } catch (e) {
    await say(`Learning failed: ${errorMessage(e)}`);
    throw e;
  } finally {
    await scratch.dropAll();
    await dropRoles(roles);
  }
}

export const isCaught = (s: SabotageRecord): boolean => s.valid && s.caught_by_rules.length + s.caught_by_builtins.length > 0;

export function freezeRules(o: Pick<LearnOptions, "database" | "version">, rules: Rule[], sabotages: SabotageRecord[], expectations: Expectations): RuleSet {
  const valid = sabotages.filter((s) => s.valid);
  return freeze({
    database: o.database, version: o.version, created_at: new Date().toISOString(),
    mutation: { caught: valid.filter(isCaught).length, valid: valid.length, caught_by_rules: valid.filter((s) => s.caught_by_rules.length > 0).length },
    expectations,
    rules: rules.map((r) => {
      const caught = valid.filter((s) => s.caught_by_rules.includes(r.id)).length;
      return { ...r, caught, proven: caught > 0 };
    }),
  });
}
