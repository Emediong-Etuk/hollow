import { existsSync } from "node:fs";
import { access } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { config } from "../config.ts";
import { errorMessage } from "../errors.ts";
import { loadRuleSet } from "../engine/ruleset.ts";
import { targetsFromEnv } from "../llm/client.ts";
import { Runner } from "../state/runner.ts";
import { Store } from "../state/store.ts";
import { buildApp } from "./app.ts";

const url = process.env.STATE_DATABASE_URL;
if (!url) throw new Error("STATE_DATABASE_URL is not set. See .env.example.");
const store = new Store(url);
let status = "starting";

const runner = new Runner({
  store, targets: targetsFromEnv(), idsOnly: (id) => id !== "shop",
  learning: { seed: 42, days: ["2026-12-10", "2026-12-20", "2026-12-28"], maxAgeHours: 26 },
});
/** The most recent 02:30 UTC, which is when the sample shop is "backed up". */
const lastBackupTime = () => {
  const t = new Date();
  if (t.getUTCHours() * 60 + t.getUTCMinutes() < 150) t.setUTCDate(t.getUTCDate() - 1);
  t.setUTCHours(2, 30, 0, 0);
  return t;
};
const targets = targetsFromEnv();
const webRoot = fileURLToPath(new URL("../../web/dist", import.meta.url));
const app = buildApp({
  learnRunsPerDay: targets.length > 0 ? config.learnRunsPerDay : 0, ...(existsSync(webRoot) ? { webRoot } : {}),
  store, runner, nightlyToken: process.env.NIGHTLY_TOKEN, demo: { seed: 42, asOf: lastBackupTime }, status: () => status,
});
await app.listen({ host: "0.0.0.0", port: Number(process.env.PORT ?? 3000) });
console.log("Listening");

async function setUp(): Promise<void> {
  await store.migrate();
  await store.addDatabase("shop", "Sample shop", true);
  await store.addDatabase("hollow", "Hollow's own history", false);
  if (process.env.BACKUP_ROLE_PASSWORD) await store.ensureBackupRole(process.env.BACKUP_ROLE_PASSWORD);
  for (const id of ["shop", "hollow"]) {
    const file = new URL(`../../rules/${id}.json`, import.meta.url);
    if (await access(file).then(() => true, () => false)) await store.saveRuleSet(await loadRuleSet(file), true);
  }
  status = "waiting for the previous copy to stop";
  const r = await runner.start(() => {
    // Another copy may take over now, so stop at once. The host restarts us, and start-up recovers the drill.
    console.error("Lost the connection that holds the queue lock");
    process.exit(1);
  });
  status = "ready";
  console.log(`Ready. Requeued ${r.requeued.length}, gave up on ${r.abandoned.length}, removed ${r.dropped} old scratch databases.`);
}
(async () => {
  for (;;) {
    try {
      return await setUp();
    } catch (e) {
      status = "waiting for the state database";
      console.error(`Set-up failed, trying again in 5 seconds: ${errorMessage(e)}`);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
})();

process.on("SIGTERM", () => {
  // Render allows 30 seconds. A drill that needs longer is recovered by the next copy.
  setTimeout(() => process.exit(0), 25_000).unref();
  void app.close().then(() => runner.stop()).then(() => store.close()).finally(() => process.exit(0));
});
