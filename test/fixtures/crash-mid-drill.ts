// Runs the queue and kills its own process, without any clean-up, right after the restore step is saved.
import { Runner } from "../../src/state/runner.ts";
import { Store } from "../../src/state/store.ts";

const runner = new Runner({ store: new Store(process.env.STATE_DATABASE_URL!), targets: [] });
runner.on("step", (_id, s) => { if (s.name === "restore") process.kill(process.pid, "SIGKILL"); });
await runner.start();
await runner.idle();
