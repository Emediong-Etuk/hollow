/** Settings read from the environment. Every variable is explained in .env.example. */
function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number, got "${raw}"`);
  return n;
}

export const config = {
  scratchPort: int("SCRATCH_PORT", 54329),
  /** Scratch databases start with this. Start-up removes leftovers that match it. */
  scratchPrefix: process.env.SCRATCH_PREFIX ?? "hl",
  /** Limits that protect a small public server and a shared model quota. */
  maxQueue: int("MAX_QUEUE", 5),
  modelCallsPerDay: int("MODEL_CALLS_PER_DAY", 40),
  learnRunsPerDay: int("LEARN_RUNS_PER_DAY", 2),
  visitorDrillsPerHour: int("VISITOR_DRILLS_PER_HOUR", 12),
  pgBin: process.env.PG_BIN ?? "/usr/lib/postgresql/16/bin",
  workDir: process.env.WORK_DIR ?? ".work",
  restoreTimeoutMs: int("RESTORE_TIMEOUT_MS", 120_000),
  ruleTimeoutMs: 5_000,
  modelTimeoutMs: 45_000,
} as const;
