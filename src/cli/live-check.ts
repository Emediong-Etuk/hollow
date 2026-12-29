/** Runs every demo on a live Hollow, one after another, and saves what came back. Calls no model. */
import { writeFile } from "node:fs/promises";

const url = (process.env.HOLLOW_URL ?? "https://hollow-tndz.onrender.com").replace(/\/$/, "");
const get = async (path: string, init?: RequestInit) => {
  const r = await fetch(url + path, { ...init, signal: AbortSignal.timeout(90_000) });
  const body = await r.json() as any;
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status} ${body.error ?? ""}`);
  return body;
};
const EXPECTED: [string | null, string][] = [["swap_payments", "HOLLOW"], ["shrink_totals", "HOLLOW"], ["missing_data", "HOLLOW"], ["cut_short", "HOLLOW"], [null, "SAFE"]];
const checked_at = new Date().toISOString();
const ids: string[] = [];
for (const [damage] of EXPECTED) ids.push((await get("/api/demo", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ damage }) })).id);
const runs = [];
for (const [i, id] of ids.entries()) {
  let d = await get(`/api/drills/${id}`);
  for (const end = Date.now() + 120_000; d.status !== "done" && Date.now() < end; d = await get(`/api/drills/${id}`)) await new Promise((r) => setTimeout(r, 1000));
  const [damage, expected] = EXPECTED[i]!;
  runs.push({
    id, damage: damage ?? "healthy", expected, verdict: d.verdict, right: d.verdict === expected, row_count_check_passed: d.row_count_check?.passed ?? null,
    seconds: d.finished_at ? (Date.parse(d.finished_at) - Date.parse(d.started_at)) / 1000 : null, reasons: d.reasons, model_calls: d.model_calls.length, started_at: d.started_at,
  });
  const r = runs.at(-1)!;
  console.log(`${r.right ? "ok   " : "WRONG"} ${r.damage}: ${r.verdict}, row counts ${r.row_count_check_passed ? "passed" : "failed"}, ${r.seconds} s, ${r.model_calls} model calls`);
}
const scratch_databases_left = (await get("/healthz")).scratch_databases as number;
console.log(`Scratch databases left: ${scratch_databases_left}`);
const file = `runs/live-check-${checked_at.replace(/[:.]/g, "-")}.json`;
await writeFile(file, JSON.stringify({ url, checked_at, runs, scratch_databases_left }, null, 2) + "\n");
console.log(`Saved ${file}`);
process.exitCode = runs.every((r) => r.right) && scratch_databases_left === 0 ? 0 : 1;
