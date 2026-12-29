import { EventEmitter } from "node:events";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { buildApp } from "../src/server/app.ts";
import { VisitorLimiter } from "../src/state/limits.ts";
import { QueueFullError, type Runner } from "../src/state/runner.ts";
import type { Store } from "../src/state/store.ts";

const submit = vi.fn(async () => ({ id: "1", created: true }));
const app = buildApp({
  store: { drillDetail: async () => null } as unknown as Store, runner: { submit } as unknown as Runner, nightlyToken: "right",
  learnRunsPerDay: 1, demo: { seed: 42, asOf: () => new Date("2026-12-28T02:30:00Z") }, status: () => "ready", visitorLimiter: new VisitorLimiter(2, 60_000),
});
beforeAll(() => app.ready().then(() => {}));
afterAll(() => app.close());

const headers = { authorization: "Bearer right", "content-type": "application/octet-stream", "x-database": "shop", "x-backup-time": "2026-12-28T02:30:00Z", "x-idempotency-key": "nightly-shop-1", "x-trigger": "nightly" };
const nightly = (h: Record<string, string> = {}, payload: Buffer = Buffer.from("PGDMP")) => app.inject({ method: "POST", url: "/api/nightly", headers: { ...headers, ...h }, payload });

it("accepts a backup from the nightly job", async () => {
  const r = await nightly({ "x-row-counts": '{"orders":3}' });
  expect(r.statusCode).toBe(202);
  expect(submit).toHaveBeenLastCalledWith(expect.objectContaining({ databaseId: "shop", triggeredBy: "nightly", idempotencyKey: "nightly-shop-1", backup: expect.objectContaining({ rowCounts: { orders: 3 } }) }));
});
it.each([[""], ["Bearer wrong"], ["right"], ["Bearer right "]])("refuses the token %j", async (authorization) => {
  submit.mockClear();
  // Fastify trims nothing here, so even a trailing space is a different token.
  expect((await nightly({ authorization })).statusCode).toBe(401);
  expect(submit).not.toHaveBeenCalled();
});
it("refuses everything when no token is configured", async () => {
  const open = buildApp({ store: {} as Store, runner: { submit } as unknown as Runner, nightlyToken: undefined, learnRunsPerDay: 0, demo: { seed: 1, asOf: () => new Date() }, status: () => "" });
  expect((await open.inject({ method: "POST", url: "/api/nightly", headers: { ...headers, authorization: "Bearer undefined" }, payload: "x" })).statusCode).toBe(401);
});
it("refuses a file over the size limit", async () => expect((await nightly({}, Buffer.alloc(5 * 1024 * 1024 + 1))).statusCode).toBe(413));
it("refuses unknown databases and empty files", async () => {
  expect((await nightly({ "x-database": "other" })).statusCode).toBe(400);
  expect((await nightly({}, Buffer.alloc(0))).statusCode).toBe(400);
});
it("lets visitors choose only listed damage, and limits how often", async () => {
  const demo = (payload: object, ip = "1.1.1.1") => app.inject({ method: "POST", url: "/api/demo", payload, headers: { "cf-connecting-ip": ip } });
  expect((await demo({ damage: "drop database" })).statusCode).toBe(400);
  expect([(await demo({ damage: "swap_payments" })).statusCode, (await demo({ damage: null })).statusCode, (await demo({ damage: null })).statusCode]).toEqual([202, 202, 429]);
  submit.mockRejectedValueOnce(new QueueFullError("full"));
  expect((await demo({ damage: null }, "2.2.2.2")).statusCode).toBe(503);
});
it("answers 404 and 400 for runs that do not exist", async () => {
  expect((await app.inject("/api/drills/0a1b2c3d-0000-4000-8000-000000000000")).statusCode).toBe(404);
  expect((await app.inject("/api/drills/1")).statusCode).toBe(400);
});
it("reports its health", async () => expect((await app.inject("/healthz")).json()).toMatchObject({ ok: true, scratch: true, scratch_databases: expect.any(Number) }));

it("serves live learning only within the daily limit, and one run at a time", async () => {
  let started = 0;
  let running: string | null = null;
  const learnApp = buildApp({
    store: { learningToday: async () => ({ started, running }) } as unknown as Store,
    runner: { submit: async () => { started++; return { id: "new", created: true }; } } as unknown as Runner,
    nightlyToken: "x", learnRunsPerDay: 1, demo: { seed: 1, asOf: () => new Date() }, status: () => "",
  });
  const ask = () => learnApp.inject({ method: "POST", url: "/api/learn", payload: {} });
  // Two clicks together must not both get in.
  expect((await Promise.all([ask(), ask()])).map((r) => r.statusCode)).toEqual([202, 429]);
  running = "old";
  expect((await ask()).json()).toEqual({ id: "old", created: false });
});

it("sends a run after every change, then ends the stream", async () => {
  const id = "0a1b2c3d-0000-4000-8000-000000000001";
  const runner = new EventEmitter();
  let status = "running";
  const liveApp = buildApp({
    store: { drill: async () => ({ id }), drillDetail: async () => ({ id, status }) } as unknown as Store, runner: runner as unknown as Runner,
    nightlyToken: "x", learnRunsPerDay: 0, demo: { seed: 1, asOf: () => new Date() }, status: () => "",
  });
  const reply = liveApp.inject(`/api/drills/${id}/events`);
  await vi.waitFor(() => expect(runner.listenerCount("change")).toBe(1));
  runner.emit("change", "another run");
  await new Promise((r) => setTimeout(r, 20));
  status = "done";
  runner.emit("done", id);
  expect((await reply).body.match(/"status":"\w+"/g)).toEqual(['"status":"running"', '"status":"done"']);
  expect(runner.listenerCount("change")).toBe(0);
});
