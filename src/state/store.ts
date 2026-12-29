import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";
import type { DrillReport, Step } from "../engine/drill.ts";
import type { LearnReport } from "../engine/learn.ts";
import { freeze, verifyRuleSet, type FrozenRule, type RuleSet } from "../engine/ruleset.ts";
import type { ModelCall } from "../llm/client.ts";

export type Trigger = "nightly" | "manual" | "demo" | "visitor_learning";
export interface NewBackup {
  databaseId: string;
  source: string;
  backupTime: Date;
  recipe?: unknown;
  content?: Buffer;
  rowCounts?: Record<string, number>;
}
export interface NewDrill { kind: "drill" | "learn"; databaseId: string; triggeredBy: Trigger; backup?: NewBackup; idempotencyKey?: string }
export interface DrillRow {
  id: string;
  kind: "drill" | "learn";
  database_id: string;
  backup_id: number | null;
  triggered_by: Trigger;
  status: "queued" | "running" | "done";
  verdict: string | null;
  restarts: number;
}
export interface BackupRow { id: number; database_id: string; source: string; backup_time: Date; recipe: unknown; content: Buffer | null; row_counts: Record<string, number> | null }

const json = (v: unknown) => (v === undefined || v === null ? null : JSON.stringify(v));

/** All reads and writes of Hollow's own history. */
export class Store {
  readonly pool: pg.Pool;
  constructor(url: string) {
    this.pool = new pg.Pool({ connectionString: url, max: 4, connectionTimeoutMillis: 15_000 });
    this.pool.on("error", (e) => console.error(`State database connection lost: ${e.message}`));
  }

  async migrate(): Promise<void> {
    await this.pool.query(await readFile(new URL("./schema.sql", import.meta.url), "utf8"));
  }
  close = (): Promise<void> => this.pool.end();

  async #tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      const out = await fn(c);
      await c.query("COMMIT");
      return out;
    } catch (e) {
      await c.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      c.release();
    }
  }

  async addDatabase(id: string, label: string, isSample: boolean): Promise<void> {
    await this.pool.query("INSERT INTO databases (id, label, is_sample) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING", [id, label, isSample]);
  }

  /** Saves a frozen rule set. Only one is active for each database. */
  async saveRuleSet(rs: RuleSet, activate: boolean): Promise<number> {
    verifyRuleSet(rs);
    return this.#tx(async (c) => {
      let id = (await c.query<{ id: number }>("SELECT id FROM rule_sets WHERE sha256 = $1", [rs.sha256])).rows[0]?.id;
      if (id === undefined) {
        const m = rs.mutation;
        id = (await c.query<{ id: number }>(
          `INSERT INTO rule_sets (database_id, version, sha256, caught, valid, caught_by_rules, expectations, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
          [rs.database, rs.version, rs.sha256, m.caught, m.valid, m.caught_by_rules, json(rs.expectations), rs.created_at])).rows[0]!.id;
        for (const [i, r] of rs.rules.entries()) {
          await c.query(
            `INSERT INTO rules (rule_set_id, position, rule_key, title, plain_english, tables, sql, severity, reasoning, proven, caught) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
            [id, i, r.id, r.title, r.plain_english, json(r.tables), r.sql, r.severity, r.reasoning, r.proven, r.caught]);
        }
      }
      if (activate) {
        await c.query("UPDATE rule_sets SET active = false WHERE database_id = $1 AND active AND id <> $2", [rs.database, id]);
        await c.query("UPDATE rule_sets SET active = true WHERE id = $1", [id]);
      }
      return id;
    });
  }

  /** Loads the active rule set and checks it against its hash, so a rule edited in the database is refused. */
  async activeRuleSet(databaseId: string): Promise<{ id: number; ruleSet: RuleSet } | null> {
    const s = (await this.pool.query(`SELECT * FROM rule_sets WHERE database_id = $1 AND active`, [databaseId])).rows[0];
    if (!s) return null;
    const rules = (await this.pool.query(
      `SELECT rule_key AS id, title, plain_english, tables, sql, severity, reasoning, proven, caught FROM rules WHERE rule_set_id = $1 ORDER BY position`, [s.id])).rows as FrozenRule[];
    const ruleSet: RuleSet = {
      ...freeze({
        database: s.database_id, version: s.version, created_at: (s.created_at as Date).toISOString(),
        mutation: { caught: s.caught, valid: s.valid, caught_by_rules: s.caught_by_rules }, expectations: s.expectations, rules,
      }),
      sha256: s.sha256,
    };
    return { id: s.id as number, ruleSet: verifyRuleSet(ruleSet) };
  }

  /** Queues a drill. The same idempotency key always returns the first drill. */
  async enqueue(d: NewDrill): Promise<{ id: string; created: boolean }> {
    return this.#tx(async (c) => {
      if (d.idempotencyKey) {
        // Serialises two copies of the same request that arrive together.
        await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [d.idempotencyKey]);
        const old = (await c.query<{ id: string }>("SELECT id FROM drills WHERE idempotency_key = $1", [d.idempotencyKey])).rows[0];
        if (old) return { id: old.id, created: false };
      }
      const b = d.backup;
      const backupId = b
        ? (await c.query<{ id: number }>(`INSERT INTO backups (database_id, source, backup_time, recipe, content, row_counts) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
            [b.databaseId, b.source, b.backupTime, json(b.recipe), b.content ?? null, json(b.rowCounts)])).rows[0]!.id
        : null;
      const id = randomUUID();
      await c.query(`INSERT INTO drills (id, kind, database_id, backup_id, triggered_by, status, idempotency_key) VALUES ($1, $2, $3, $4, $5, 'queued', $6)`,
        [id, d.kind, d.databaseId, backupId, d.triggeredBy, d.idempotencyKey ?? null]);
      return { id, created: true };
    });
  }

  async drill(id: string): Promise<DrillRow | null> {
    return (await this.pool.query<DrillRow>("SELECT * FROM drills WHERE id = $1", [id])).rows[0] ?? null;
  }
  async backup(id: number): Promise<BackupRow> {
    return (await this.pool.query<BackupRow>("SELECT * FROM backups WHERE id = $1", [id])).rows[0]!;
  }
  /** Oldest first, with interrupted drills ahead of new ones. */
  async nextQueued(): Promise<DrillRow | null> {
    return (await this.pool.query<DrillRow>("SELECT * FROM drills WHERE status = 'queued' ORDER BY restarts DESC, queued_at LIMIT 1")).rows[0] ?? null;
  }
  async queueLength(): Promise<number> {
    return (await this.pool.query<{ n: number }>("SELECT count(*)::int AS n FROM drills WHERE status <> 'done'")).rows[0]!.n;
  }
  async markRunning(id: string, ruleSetId: number | null): Promise<void> {
    await this.pool.query("UPDATE drills SET status = 'running', started_at = coalesce(started_at, now()), rule_set_id = $2 WHERE id = $1", [id, ruleSetId]);
  }

  /**
   * Call at start-up. A drill still marked as running was cut off, so it is queued again, at most twice.
   * After that it is closed as COULD NOT VERIFY. Returns what happened to each.
   */
  async recoverInterrupted(maxRestarts = 2): Promise<{ requeued: string[]; abandoned: string[] }> {
    return this.#tx(async (c) => {
      const requeued = (await c.query<{ id: string }>("UPDATE drills SET status = 'queued', restarts = restarts + 1 WHERE status = 'running' AND restarts < $1 RETURNING id", [maxRestarts])).rows.map((r) => r.id);
      const abandoned = (await c.query<{ id: string; backup_id: number | null }>(
        `UPDATE drills SET status = 'done', finished_at = now(), verdict = 'COULD_NOT_VERIFY', reasons = $1, warnings = '[]' WHERE status = 'running' RETURNING id, backup_id`,
        [json([`The app restarted ${maxRestarts + 1} times during this drill, so it was stopped.`])])).rows;
      await c.query("UPDATE backups SET content = NULL WHERE id = ANY($1)", [abandoned.map((a) => a.backup_id)]);
      return { requeued, abandoned: abandoned.map((a) => a.id) };
    });
  }

  async saveBackupFile(id: number, bytes: number, sha256: string): Promise<void> {
    await this.pool.query("UPDATE backups SET bytes = $2, sha256 = $3 WHERE id = $1", [id, bytes, sha256]);
  }
  async saveStep(drillId: string, run: number, s: Step): Promise<void> {
    await this.pool.query(`INSERT INTO drill_steps (drill_id, run, name, status, started_at, ms, summary, detail) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [drillId, run, s.name, s.status, s.started_at, s.ms, s.summary, json(s.detail)]);
  }

  async finishDrill(id: string, backupId: number, r: DrillReport, o: { idsOnly: boolean; rowCountCheck?: unknown }): Promise<void> {
    await this.#tx(async (c) => {
      const byRule = new Map(r.rule_results.map((x) => [x.rule_id, x]));
      for (const k of r.checks) {
        const x = byRule.get(k.id);
        const rows = x && x.rows.length > 0 ? (o.idsOnly ? x.rows.map(onlyIds) : x.rows) : null;
        await c.query(`INSERT INTO rule_results (drill_id, check_key, kind, title, outcome, violations, failing_rows, detail, ms) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [id, k.id, k.kind, k.title, k.outcome, x?.violations ?? null, json(rows), k.detail ?? null, x?.ms ?? null]);
      }
      await c.query("UPDATE backups SET content = NULL WHERE id = $1", [backupId]);
      await c.query(
        `UPDATE drills SET status = 'done', finished_at = now(), verdict = $2, reasons = $3, warnings = $4, row_counts = $5, repairs = $6, row_count_check = $7 WHERE id = $1`,
        [id, r.verdict, json(r.reasons), json(r.warnings), json(r.row_counts), json(r.repairs), json(o.rowCountCheck)]);
    });
  }

  async finishLearning(id: string, r: LearnReport): Promise<void> {
    await this.#tx(async (c) => {
      for (const s of r.sabotages) {
        await c.query(
          `INSERT INTO sabotages (drill_id, sabotage_key, round, operator, spec, seed, description, rows_changed, valid, invalid_reason, caught_by_rules, caught_by_builtins) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [id, s.sabotage.id, s.round, s.sabotage.operator, json(s.sabotage), s.sabotage.seed, s.description, s.rows_changed, s.valid, s.invalid_reason ?? null, json(s.caught_by_rules), json(s.caught_by_builtins)]);
      }
      const summary = { stopped_because: r.stopped_because, rounds: r.rounds, rejected_rules: r.rejected_rules, rule_set: r.rule_set };
      await c.query("UPDATE drills SET status = 'done', finished_at = now(), summary = $2 WHERE id = $1", [id, json(summary)]);
    });
  }

  /** Closes a run that could not finish for a reason of our own. */
  async failRun(id: string, reason: string): Promise<void> {
    await this.pool.query(`UPDATE drills SET status = 'done', finished_at = now(), verdict = 'COULD_NOT_VERIFY', reasons = $2, warnings = '[]' WHERE id = $1`, [id, json([reason])]);
    await this.pool.query("UPDATE backups SET content = NULL WHERE id = (SELECT backup_id FROM drills WHERE id = $1)", [id]);
  }

  /** Row counts from the newest drill that came back SAFE. A visitor's demo is never used. */
  async lastHealthyCounts(databaseId: string): Promise<Record<string, number> | null> {
    const r = await this.pool.query<{ row_counts: Record<string, number> }>(
      `SELECT row_counts FROM drills WHERE database_id = $1 AND verdict = 'SAFE' AND triggered_by IN ('nightly', 'manual') ORDER BY finished_at DESC LIMIT 1`, [databaseId]);
    return r.rows[0]?.row_counts ?? null;
  }

  async saveModelCall(drillId: string, m: ModelCall): Promise<void> {
    await this.pool.query(
      `INSERT INTO model_calls (drill_id, purpose, prompt_hash, target, model, attempt, status, validated, input_tokens, output_tokens, cost_usd, ms, error, response) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [drillId, m.purpose, m.prompt_hash, m.role, m.model, m.attempt, m.status, m.validated, m.input_tokens, m.output_tokens, m.cost_usd, m.ms, m.error, m.response]);
  }
  /** A validated answer this run already received, so a restart does not ask again. */
  async savedAnswer(drillId: string, promptHash: string): Promise<string | null> {
    const r = await this.pool.query<{ response: string }>("SELECT response FROM model_calls WHERE drill_id = $1 AND prompt_hash = $2 AND validated ORDER BY id DESC LIMIT 1", [drillId, promptHash]);
    return r.rows[0]?.response ?? null;
  }
  async modelCallsToday(): Promise<number> {
    return (await this.pool.query<{ n: number }>("SELECT count(*)::int AS n FROM model_calls WHERE called_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'")).rows[0]!.n;
  }
}

/** Keeps only identifier columns, for databases whose rows must not be shown. */
export function onlyIds(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).filter(([k, v]) => /(^|_)id$/.test(k) && (typeof v === "number" || /^[0-9a-f-]{1,36}$/i.test(String(v)))));
}
