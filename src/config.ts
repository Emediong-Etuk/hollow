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
  pgBin: process.env.PG_BIN ?? "/usr/lib/postgresql/16/bin",
  workDir: process.env.WORK_DIR ?? ".work",
  restoreTimeoutMs: int("RESTORE_TIMEOUT_MS", 120_000),
  ruleTimeoutMs: 5_000,
  modelTimeoutMs: 45_000,
} as const;
