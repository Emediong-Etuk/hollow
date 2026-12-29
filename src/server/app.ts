import { createHash, timingSafeEqual } from "node:crypto";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { z } from "zod";
import { config } from "../config.ts";
import { withClient } from "../pg/scratch.ts";
import { DEMO_DAMAGE, type DemoDamage } from "../shop/recipe.ts";
import { VisitorLimiter } from "../state/limits.ts";
import { QueueFullError, type Runner } from "../state/runner.ts";
import type { Store } from "../state/store.ts";

/** Larger than any backup we make ourselves, and small enough for a 512 MB server. */
const MAX_DUMP_BYTES = 5 * 1024 * 1024;
/** Pages that may follow a run live at once. Others poll. */
const MAX_LIVE_PAGES = 40;
const SECURITY_HEADERS = {
  "content-security-policy": "default-src 'self'; img-src 'self' data:; font-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

export interface AppOptions {
  store: Store;
  runner: Runner;
  nightlyToken: string | undefined;
  /** The sample shop that demos damage. */
  demo: { seed: number; asOf: () => Date };
  status: () => string;
  visitorLimiter?: VisitorLimiter;
  /** Learning runs visitors may start per day. 0 when no model is configured. */
  learnRunsPerDay: number;
  /** The built website. */
  webRoot?: string;
}

const counts = z.record(z.string().max(63), z.number().int().min(0));
const nightlyHeaders = z.object({
  "x-database": z.enum(["shop", "hollow"]),
  "x-backup-time": z.iso.datetime({ offset: true }),
  "x-idempotency-key": z.string().regex(/^[\w.:-]{8,120}$/),
  "x-trigger": z.enum(["nightly", "manual"]),
  "x-row-counts": z.string().max(4000).optional(),
});
const demoBody = z.object({ damage: z.enum(Object.keys(DEMO_DAMAGE) as [DemoDamage, ...DemoDamage[]]).nullable() });

export function buildApp(o: AppOptions): FastifyInstance {
  const app = Fastify({ logger: false, bodyLimit: 16 * 1024 });
  const visitors = o.visitorLimiter ?? new VisitorLimiter(config.visitorDrillsPerHour, 3_600_000);

  app.addHook("onSend", async (_req, reply) => { reply.headers(SECURITY_HEADERS); });
  app.addContentTypeParser("application/octet-stream", { parseAs: "buffer", bodyLimit: MAX_DUMP_BYTES }, (_req, body, done) => done(null, body));
  app.setErrorHandler((e: Error & { statusCode?: number }, _req, reply) => {
    if (e instanceof z.ZodError) return reply.code(400).send({ error: z.prettifyError(e) });
    if (e instanceof QueueFullError) return reply.code(503).header("retry-after", "60").send({ error: e.message });
    const code = e.statusCode ?? 500;
    if (code >= 500) console.error(`Request failed: ${e.message}`);
    return reply.code(code).send({ error: code >= 500 ? "Something went wrong on our side." : e.message });
  });

  app.get("/healthz", async (_req, reply) => {
    // The count shows whether drills clean up after themselves. It is 0 when nothing is running.
    const open = await withClient("postgres", "postgres", (c) => c.query<{ n: number }>("SELECT count(*)::int AS n FROM pg_database WHERE starts_with(datname, $1)", [`${config.scratchPrefix}_`])).then((r) => r.rows[0]!.n, () => null);
    const scratch = open !== null;
    // Only a broken scratch server is worth a restart. A state database outage would not be fixed by one.
    return reply.code(scratch ? 200 : 503).send({ ok: scratch, scratch, scratch_databases: open, status: o.status() });
  });

  app.post("/api/nightly", {
    // Checked before the body is read, so a stranger cannot make us buffer an upload.
    onRequest: async (req, reply) => {
      if (!tokenMatches(req.headers.authorization, o.nightlyToken)) return reply.code(401).send({ error: "A valid token is needed." });
    },
  }, async (req, reply) => {
    const h = nightlyHeaders.parse(req.headers);
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) return reply.code(400).send({ error: "Send the backup as application/octet-stream." });
    const rowCounts = h["x-row-counts"] ? counts.parse(JSON.parse(h["x-row-counts"])) : undefined;
    const databaseId = h["x-database"];
    const r = await o.runner.submit({
      kind: "drill", databaseId, triggeredBy: h["x-trigger"], idempotencyKey: h["x-idempotency-key"],
      backup: { databaseId, source: h["x-trigger"], backupTime: new Date(h["x-backup-time"]), content: req.body, ...(rowCounts ? { rowCounts } : {}) },
    });
    return reply.code(r.created ? 202 : 200).send(r);
  });

  app.post("/api/demo", async (req, reply) => {
    const { damage } = demoBody.parse(req.body);
    const wait = visitors.take(visitorAddress(req));
    if (wait > 0) return reply.code(429).header("retry-after", String(wait)).send({ error: `You have run a lot of drills. Please wait ${Math.ceil(wait / 60)} minutes.` });
    const asOf = o.demo.asOf();
    const r = await o.runner.submit({
      kind: "drill", databaseId: "shop", triggeredBy: "demo",
      backup: { databaseId: "shop", source: "demo", backupTime: asOf, recipe: { seed: o.demo.seed, as_of: asOf.toISOString(), damage } },
    });
    return reply.code(202).send(r);
  });

  app.get("/api/drills/:id", async (req, reply) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const d = await o.store.drillDetail(id);
    return d ?? reply.code(404).send({ error: "There is no run with this ID." });
  });
  app.get("/api/history", () => o.store.history());
  app.get("/api/overview", async () => {
    const [databases, learning] = await Promise.all([o.store.databases(), o.store.learningToday()]);
    return {
      databases,
      demos: Object.entries(DEMO_DAMAGE).map(([id, d]) => ({ id, label: d.label })),
      learning: { per_day: o.learnRunsPerDay, left: Math.max(0, o.learnRunsPerDay - learning.started), running: learning.running },
    };
  });

  // One at a time, so that two clicks together cannot both pass the daily limit.
  let learnGate: Promise<unknown> = Promise.resolve();
  app.post("/api/learn", (_req, reply) => {
    const turn = learnGate.then(() => startLearning(reply));
    learnGate = turn.catch(() => {});
    return turn;
  });
  async function startLearning(reply: FastifyReply) {
    const { started, running } = await o.store.learningToday();
    if (running) return { id: running, created: false };
    if (started >= o.learnRunsPerDay) return reply.code(429).send({ error: o.learnRunsPerDay === 0 ? "Live learning is off." : "Today's live learning runs are used up." });
    return reply.code(202).send(await o.runner.submit({ kind: "learn", databaseId: "shop", triggeredBy: "visitor_learning" }));
  }

  // Sends the whole run after every change, in the same shape as /api/drills/:id, so a page can switch to polling at any time.
  const live = new Set<() => void>();
  app.addHook("preClose", async () => { for (const end of [...live]) end(); });
  app.get("/api/drills/:id/events", async (req, reply) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    if (live.size >= MAX_LIVE_PAGES) return reply.code(503).send({ error: "Too many live pages. Use polling." });
    if (!(await o.store.drill(id))) return reply.code(404).send({ error: "There is no run with this ID." });
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { ...SECURITY_HEADERS, "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" });
    const beat = setInterval(() => res.write(": still here\n\n"), 15_000);
    const end = () => {
      clearInterval(beat);
      o.runner.off("change", onChange).off("done", onChange);
      live.delete(end);
      res.end();
    };
    let sending = Promise.resolve();
    const onChange = (changed: string) => {
      if (changed !== id) return;
      sending = sending.then(async () => {
        if (!live.has(end)) return;
        const d = await o.store.drillDetail(id);
        res.write(`data: ${JSON.stringify(d)}\n\n`);
        if (d?.status === "done") end();
      }).catch(end);
    };
    live.add(end);
    res.on("close", end);
    o.runner.on("change", onChange).on("done", onChange);
    onChange(id);
  });

  if (o.webRoot) {
    app.register(fastifyStatic, { root: o.webRoot, index: false, wildcard: false, immutable: true, maxAge: "30d" });
    // The page picks what to show from the address. It must never be cached, because it names the current files.
    const page = async (_req: FastifyRequest, reply: FastifyReply) => reply.header("cache-control", "no-cache").sendFile("index.html", { cacheControl: false });
    app.get("/", page);
    app.get("/runs/:id", page);
  }
  return app;
}

/** Hashing first gives both sides the same length, which the constant-time comparison needs. */
function tokenMatches(header: string | undefined, token: string | undefined): boolean {
  if (!token) return false;
  const h = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(h(header ?? ""), h(`Bearer ${token}`));
}

/** Used only for the in-memory limit, and never stored. The Cloudflare header cannot be set by the visitor. */
function visitorAddress(req: FastifyRequest): string {
  const cf = req.headers["cf-connecting-ip"];
  return typeof cf === "string" ? cf : req.ip;
}
