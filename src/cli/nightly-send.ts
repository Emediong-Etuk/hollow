/** Sends one backup to a running Hollow, waits for the verdict, and exits with an error unless it is SAFE. With --no-rules-yet, a database that has no rules gives a warning instead. */
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { errorMessage } from "../errors.ts";
import { nightlyOutcome } from "./nightly-outcome.ts";

const { values: a } = parseArgs({ options: { file: { type: "string" }, database: { type: "string" }, "backup-time": { type: "string" }, trigger: { type: "string" }, key: { type: "string" }, "no-rules-yet": { type: "boolean", default: false } } });
const [url, token] = [process.env.HOLLOW_URL?.replace(/\/$/, ""), process.env.NIGHTLY_TOKEN];
if (!url || !token) throw new Error("Set HOLLOW_URL and NIGHTLY_TOKEN.");
if (!a.file || !a.database || !a["backup-time"] || !a.trigger || !a.key) throw new Error("Needs --file, --database, --backup-time, --trigger and --key.");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Repeats a request until `good` accepts the answer. Safe for the upload too, because of its idempotency key. */
async function until<T>(what: string, minutes: number, path: string, init: RequestInit, good: (status: number, body: any) => T | undefined): Promise<T> {
  const end = Date.now() + minutes * 60_000;
  let last = "no answer";
  while (Date.now() < end) {
    try {
      const res = await fetch(url + path, { ...init, signal: AbortSignal.timeout(60_000) });
      const text = await res.text();
      last = `HTTP ${res.status} ${text.slice(0, 200)}`;
      if (res.status >= 400 && res.status < 500 && res.status !== 429) throw new Refused(`${what}: ${last}`);
      const v = good(res.status, JSON.parse(text));
      if (v !== undefined) return v;
    } catch (e) {
      if (e instanceof Refused) throw e;
      last = errorMessage(e);
    }
    await sleep(5000);
  }
  throw new Error(`${what} did not work within ${minutes} minutes. Last answer: ${last}`);
}
class Refused extends Error {}

await until("Waking Hollow up", 6, "/healthz", {}, (_s, b) => (b.status === "ready" ? true : undefined));
const meta = await readFile(`${a.file}.meta.json`, "utf8").then((t) => JSON.parse(t) as { row_counts?: Record<string, number> }, () => null);
const { id } = await until("Sending the backup", 3, "/api/nightly", {
  method: "POST", body: await readFile(a.file),
  headers: {
    authorization: `Bearer ${token}`, "content-type": "application/octet-stream", "x-database": a.database, "x-backup-time": a["backup-time"],
    "x-idempotency-key": a.key, "x-trigger": a.trigger, ...(meta?.row_counts ? { "x-row-counts": JSON.stringify(meta.row_counts) } : {}),
  },
}, (status, b) => (status < 300 && b.id ? (b as { id: string }) : undefined));
console.log(`Drill ${id}`);
const d = await until("The drill", 10, `/api/drills/${id}`, {}, (_s, b) => (b.status === "done" ? (b as { verdict: string; reasons: string[]; warnings: string[] }) : undefined));
console.log(`${a.database}: ${d.verdict.replaceAll("_", " ")}`);
for (const x of [...d.reasons, ...d.warnings]) console.log(`  - ${x}`);
const outcome = nightlyOutcome(d, a["no-rules-yet"]);
if (outcome === "warn") console.log(`::warning title=${a.database} could not be verified::The backup arrived, but no rules have been learned for this database yet. It has not been checked.`);
process.exitCode = outcome === "fail" ? 1 : 0;
