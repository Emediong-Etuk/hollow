import { EventEmitter } from "node:events";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { makeRestorer } from "../agents/agents.ts";
import { config } from "../config.ts";
import { runDrill, type Step } from "../engine/drill.ts";
import { learn } from "../engine/learn.ts";
import { rowCountCheck } from "../engine/row-count.ts";
import { ModelUnavailableError, errorMessage } from "../errors.ts";
import { ModelClient, type ModelTarget } from "../llm/client.ts";
import { Scratch, dropLeftovers, ensureRoles } from "../pg/scratch.ts";
import { cook, recipeSchema } from "../shop/recipe.ts";
import type { DrillRow, NewDrill, Store } from "./store.ts";

export const NO_RULES_YET = "No rules have been learned for this database yet.";

type Lane = "drill" | "learn";

export class QueueFullError extends Error {
  override name = "QueueFullError";
}
export interface RunnerOptions {
  store: Store;
  targets: ModelTarget[];
  /** Databases whose rows must never be shown, only their IDs. */
  idsOnly?: (databaseId: string) => boolean;
  /** For sample learning: the shop's seed and the backup days to learn from. */
  learning?: { seed: number; days: string[]; maxAgeHours: number };
  maxQueue?: number;
  modelCallsPerDay?: number;
}

/**
 * Works through the queue, saving every step. Drills run one at a time. Learning has its own lane, also one at a time,
 * because it mostly waits for a model and would hold up drills for minutes.
 * Emits "step" with (drillId, step), "change" with (drillId) after each saved change, and "done" with (drillId).
 */
export class Runner extends EventEmitter {
  readonly #o: RunnerOptions;
  readonly #working = new Map<Lane, Promise<void>>();
  /** Lanes that got new work while busy. They look at the queue once more, so a run added at the last moment is not left waiting. */
  readonly #again = new Set<Lane>();
  #stopping = false;
  #leading = false;
  #release: (() => Promise<void>) | null = null;

  constructor(o: RunnerOptions) {
    super();
    this.#o = o;
    this.setMaxListeners(0); // One for each open page. The server limits those.
  }

  /** Waits to be the only worker, picks up where a crashed process stopped, then starts on the queue. */
  async start(onLost: () => void = () => {}): Promise<{ requeued: string[]; abandoned: string[]; dropped: number }> {
    this.#release = await this.#o.store.lead(onLost);
    await ensureRoles();
    const dropped = await dropLeftovers();
    const r = await this.#o.store.recoverInterrupted();
    this.#leading = true;
    this.#kick();
    return { ...r, dropped };
  }

  /** Finishes the current run, then stops. */
  async stop(): Promise<void> {
    this.#stopping = true;
    await this.idle();
    await this.#release?.();
  }

  /** Resolves when the queue is empty. */
  async idle(): Promise<void> {
    while (this.#working.size > 0) await Promise.all(this.#working.values());
  }

  /** Adds a run to the queue. Our own runs always get in: they carry a token and an idempotency key. */
  async submit(d: NewDrill): Promise<{ id: string; created: boolean }> {
    if (d.kind === "drill" && d.triggeredBy !== "nightly" && d.triggeredBy !== "manual" && (await this.#o.store.queueLength()) >= (this.#o.maxQueue ?? config.maxQueue)) {
      throw new QueueFullError("The queue is full. Please try again in a minute.");
    }
    const r = await this.#o.store.enqueue(d);
    this.#kick();
    return r;
  }

  #kick(): void {
    for (const lane of ["drill", "learn"] as const) {
      if (this.#stopping || !this.#leading) continue;
      if (this.#working.has(lane)) { this.#again.add(lane); continue; }
      this.#working.set(lane, this.#work(lane)
        .catch((e: unknown) => console.error(`The queue stopped: ${errorMessage(e)}`))
        .finally(() => {
          this.#working.delete(lane);
          if (this.#again.delete(lane)) this.#kick();
        }));
    }
  }

  async #work(lane: Lane): Promise<void> {
    for (;;) {
      if (this.#stopping) return;
      const d = await this.#o.store.nextQueued(lane);
      if (!d) return;
      try {
        await (d.kind === "learn" ? this.#learn(d) : this.#drill(d));
      } catch (e) {
        console.error(`Run ${d.id} failed: ${errorMessage(e)}`);
        // If the state database is the problem, this throws too. The run stays open and is recovered at the next start.
        await this.#o.store.failRun(d.id, `The drill failed on our side: ${errorMessage(e)}`);
      }
      this.emit("done", d.id);
    }
  }

  #client(drillId: string): ModelClient {
    const { store, targets, modelCallsPerDay = config.modelCallsPerDay } = this.#o;
    return new ModelClient({
      targets,
      onCall: (c) => store.saveModelCall(drillId, c),
      lookup: (hash) => store.savedAnswer(drillId, hash),
      beforeCall: async () => {
        if ((await store.modelCallsToday()) >= modelCallsPerDay) throw new ModelUnavailableError(`Today's limit of ${modelCallsPerDay} model calls is used up.`);
      },
    });
  }

  async #step(d: DrillRow, s: Step): Promise<void> {
    await this.#o.store.saveStep(d.id, d.restarts, s);
    this.emit("step", d.id, s);
    this.emit("change", d.id);
  }

  async #drill(d: DrillRow): Promise<void> {
    const { store } = this.#o;
    const active = await store.activeRuleSet(d.database_id);
    await store.markRunning(d.id, active?.id ?? null);
    this.emit("change", d.id);
    if (!active) return store.failRun(d.id, NO_RULES_YET);

    const backup = await store.backup(d.backup_id!);
    await mkdir(config.workDir, { recursive: true });
    const file = join(config.workDir, `${d.id}.dump`);
    try {
      let counts = backup.row_counts;
      if (backup.content) await writeFile(file, backup.content);
      else counts = (await cook(new Scratch(), recipeSchema.parse(backup.recipe), file)).row_counts;

      const report = await runDrill({
        file, backupTime: backup.backup_time, ruleSet: active.ruleSet, previousCounts: await store.lastHealthyCounts(d.database_id),
        askRestorer: makeRestorer(this.#client(d.id)),
        onStep: (s) => this.#step(d, s),
      });
      await store.saveBackupFile(backup.id, report.file.bytes, report.file.sha256);
      await store.finishDrill(d.id, backup.id, report, { idsOnly: this.#o.idsOnly?.(d.database_id) ?? true, rowCountCheck: rowCountCheck(report, counts) });
    } finally {
      await rm(file, { force: true });
      await rm(`${file}.meta.json`, { force: true });
    }
  }

  /** Learns on sample data. The result is saved for viewing and never replaces the active rules. */
  async #learn(d: DrillRow): Promise<void> {
    const { store, learning } = this.#o;
    await store.markRunning(d.id, null);
    if (!learning) return store.failRun(d.id, "Live learning is switched off.");
    await mkdir(config.workDir, { recursive: true });
    const files: string[] = [];
    try {
      const baselines = [];
      for (const day of learning.days) {
        const file = join(config.workDir, `${d.id}-${day}.dump`);
        files.push(file);
        const as_of = `${day}T02:30:00Z`;
        await cook(new Scratch(), { seed: learning.seed, as_of, damage: null }, file);
        baselines.push({ file, backupTime: new Date(as_of) });
      }
      const report = await learn({
        database: d.database_id, version: 0, baselines, maxAgeHours: learning.maxAgeHours, client: this.#client(d.id),
        onEvent: (summary) => this.#step(d, { name: "learn", status: "ok", started_at: new Date().toISOString(), ms: 0, summary }),
      });
      await store.finishLearning(d.id, report);
    } finally {
      for (const f of files) for (const x of [f, `${f}.meta.json`]) await rm(x, { force: true });
    }
  }
}
