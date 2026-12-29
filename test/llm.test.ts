import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ModelUnavailableError } from "../src/errors.ts";
import { ModelClient, targetsFromEnv, type ClientOptions, type ModelCall, type ModelTarget } from "../src/llm/client.ts";

const target = (role: "primary" | "fallback"): ModelTarget => ({ role, baseUrl: `https://${role}.test`, apiKey: "k", model: `${role}-model` });
const schema = z.object({ n: z.number() });
type Step = (signal: AbortSignal) => Response | Promise<Response>;
const answer = (content: string): Step => () => Response.json({ choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 5 } });
const status = (code: number, headers: Record<string, string> = {}): Step => () => new Response("no", { status: code, headers });
const hang: Step = (signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));

/** Plays a script of replies for each model. The last reply repeats. */
function setup(script: { primary: Step[]; fallback?: Step[] }, o: Partial<ClientOptions> = {}) {
  const calls: ModelCall[] = [];
  const waits: number[] = [];
  const bodies: { messages: { content: string }[] }[] = [];
  const used = { primary: 0, fallback: 0 };
  const client = new ModelClient({
    targets: [target("primary"), ...(script.fallback ? [target("fallback")] : [])],
    onCall: (c) => { calls.push(c); },
    sleep: async (ms) => { waits.push(ms); },
    timeoutMs: 30,
    fetch: (async (url: string, init: RequestInit) => {
      const role = url.includes("primary") ? "primary" : "fallback";
      bodies.push(JSON.parse(init.body as string));
      const steps = script[role]!;
      return steps[Math.min(used[role]++, steps.length - 1)]!(init.signal!);
    }) as typeof fetch,
    ...o,
  });
  return { calls, waits, bodies, ask: () => client.ask("test", [{ role: "user", content: "hi" }], schema) };
}
const log = (calls: ModelCall[]) => calls.map((c) => `${c.role}:${c.status}`);

describe("rate limits", () => {
  it("waits and tries again, for at least as long as Retry-After asks", async () => {
    const t = setup({ primary: [status(429, { "retry-after": "20" }), answer('{"n":1}')] });
    expect(await t.ask()).toEqual({ n: 1 });
    expect(t.waits[0]).toBeGreaterThanOrEqual(20_000);
  });
  it("backs off for longer each time, then uses the fallback", async () => {
    const t = setup({ primary: [status(429)], fallback: [answer('{"n":2}')] });
    expect(await t.ask()).toEqual({ n: 2 });
    expect(t.waits).toHaveLength(4);
    expect(t.waits[3]).toBeGreaterThan(t.waits[0]!);
  });
  it("does not wait minutes when the fallback is free now", async () => {
    const t = setup({ primary: [status(429, { "retry-after": "600" })], fallback: [answer('{"n":2}')] });
    expect(await t.ask()).toEqual({ n: 2 });
    expect(t.waits).toEqual([]);
  });
});

it("a timeout is retried once, then the fallback answers", async () => {
  const t = setup({ primary: [hang], fallback: [answer('{"n":3}')] });
  expect(await t.ask()).toEqual({ n: 3 });
  expect(log(t.calls)).toEqual(["primary:timeout", "primary:timeout", "fallback:ok"]);
});

describe("invalid output", () => {
  it("sends the validation error back once", async () => {
    const t = setup({ primary: [answer('{"n":"one"}'), answer('```json\n{"n":1}\n```')] });
    expect(await t.ask()).toEqual({ n: 1 });
    expect(t.bodies[1]!.messages.at(-1)!.content).toMatch(/did not validate[\s\S]*number/);
  });
  it("then uses the fallback, then stops cleanly", async () => {
    const t = setup({ primary: [answer("sorry")], fallback: [answer("{}")] });
    await expect(t.ask()).rejects.toThrow(ModelUnavailableError);
    expect(log(t.calls)).toEqual(["primary:invalid", "primary:invalid", "fallback:invalid", "fallback:invalid"]);
    expect(t.calls.every((c) => !c.validated)).toBe(true);
  });
});

it("both models down gives one clear error", async () => {
  const t = setup({ primary: [status(503)], fallback: [status(500)] });
  await expect(t.ask()).rejects.toThrow(/primary.*503.*fallback.*500/);
});
it("a refused key is not retried", async () => {
  const t = setup({ primary: [status(401)], fallback: [answer('{"n":4}')] });
  await t.ask();
  expect(log(t.calls)).toEqual(["primary:error", "fallback:ok"]);
});
it("no configured model is reported as unavailable", async () => {
  expect(targetsFromEnv({})).toEqual([]);
  await expect(new ModelClient({ targets: [] }).ask("x", [], schema)).rejects.toThrow(ModelUnavailableError);
});
it("a saved answer is reused without a call", async () => {
  const t = setup({ primary: [status(500)] }, { lookup: async () => '{"n":9}' });
  expect(await t.ask()).toEqual({ n: 9 });
  expect(t.calls).toEqual([]);
});
it("records tokens, and leaves the cost empty when the provider does not state one", async () => {
  const t = setup({ primary: [answer('{"n":1}')] });
  await t.ask();
  expect(t.calls[0]).toMatchObject({ input_tokens: 10, output_tokens: 5, cost_usd: null, validated: true, attempt: 1 });
});
it("does not record account details from an error reply", async () => {
  const t = setup({ primary: [() => Response.json({ error: { message: "Upstream failed" }, user_id: "user_secret" }, { status: 502 })] });
  await expect(t.ask()).rejects.toThrow(/Upstream failed/);
  expect(JSON.stringify(t.calls)).not.toContain("user_secret");
});
