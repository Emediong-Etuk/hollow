import { createHash } from "node:crypto";
import { z } from "zod";
import { config } from "../config.ts";
import { ModelUnavailableError, errorMessage } from "../errors.ts";

export interface ModelTarget { role: "primary" | "fallback"; baseUrl: string; apiKey: string; model: string; /** Sent as OpenRouter's `reasoning` option. Unset leaves it out, because other providers may refuse it. */ reasoning?: "off" | "low" | "medium" | "high" }
export interface ModelCall {
  purpose: string;
  prompt_hash: string;
  role: "primary" | "fallback";
  model: string;
  attempt: number;
  status: "ok" | "invalid" | "rate_limited" | "timeout" | "error";
  validated: boolean;
  input_tokens: number | null;
  output_tokens: number | null;
  /** Only set when the provider reports a cost. We never estimate one. */
  cost_usd: number | null;
  ms: number;
  error: string | null;
  response: string | null;
}
export interface Message { role: "system" | "user" | "assistant"; content: string }
export interface ClientOptions {
  targets: ModelTarget[];
  onCall?: (c: ModelCall) => Promise<void> | void;
  /** Returns an already validated answer to the same prompt, so a restarted run does not pay for it twice. */
  lookup?: (promptHash: string) => Promise<string | null>;
  /** Throws ModelUnavailableError if another call would go over a limit. */
  beforeCall?: () => Promise<void> | void;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  fetch?: typeof fetch;
}

const MAX_RATE_LIMIT_WAITS = 4;
const MAX_WAIT_MS = 30_000;

export function targetsFromEnv(env: NodeJS.ProcessEnv = process.env): ModelTarget[] {
  const out: ModelTarget[] = [];
  for (const role of ["primary", "fallback"] as const) {
    const p = `MODEL_${role.toUpperCase()}`;
    const [baseUrl, apiKey, model] = [env[`${p}_BASE_URL`], env[`${p}_API_KEY`], env[`${p}_NAME`]];
    const reasoning = z.enum(["off", "low", "medium", "high"]).optional().parse(env[`${p}_REASONING`] || undefined);
    if (baseUrl && apiKey && model) out.push({ role, baseUrl: baseUrl.replace(/\/$/, ""), apiKey, model, ...(reasoning ? { reasoning } : {}) });
  }
  return out;
}

/** Calls an OpenAI-compatible API and returns validated data, or throws ModelUnavailableError. */
export class ModelClient {
  readonly #o: ClientOptions;
  constructor(o: ClientOptions) {
    this.#o = o;
  }

  async ask<T>(purpose: string, messages: Message[], schema: z.ZodType<T>): Promise<T> {
    const hash = createHash("sha256").update(JSON.stringify([purpose, messages])).digest("hex");
    const saved = await this.#o.lookup?.(hash);
    if (saved) {
      const parsed = parseAnswer(saved, schema);
      if (parsed.ok) return parsed.value;
    }
    if (this.#o.targets.length === 0) throw new ModelUnavailableError("No model is configured.");
    const problems: string[] = [];
    for (const target of this.#o.targets) {
      const r = await this.#askTarget(target, purpose, hash, messages, schema);
      if (r.ok) return r.value;
      problems.push(`${target.role} (${target.model}): ${r.error}`);
    }
    throw new ModelUnavailableError(problems.join("; "));
  }

  async #askTarget<T>(t: ModelTarget, purpose: string, hash: string, original: Message[], schema: z.ZodType<T>): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
    const sleep = this.#o.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    let messages = original;
    let waits = 0;
    let retried = false; // One retry for a timeout or server error.
    let corrected = false; // One chance to fix an answer that does not validate.
    for (let attempt = 1; ; attempt++) {
      await this.#o.beforeCall?.();
      const t0 = performance.now();
      const r = await this.#request(t, messages);
      const record = (status: ModelCall["status"], error: string | null, validated: boolean) =>
        this.#o.onCall?.({
          purpose, prompt_hash: hash, role: t.role, model: t.model, attempt, status, validated, error, ms: Math.round(performance.now() - t0),
          input_tokens: r.usage?.prompt_tokens ?? null, output_tokens: r.usage?.completion_tokens ?? null, cost_usd: r.usage?.cost ?? null, response: r.text ?? null,
        });

      if (r.status === "ok") {
        const parsed = parseAnswer(r.text!, schema);
        if (parsed.ok) {
          await record("ok", null, true);
          return parsed;
        }
        await record("invalid", parsed.error, false);
        if (corrected) return { ok: false, error: `answer did not validate: ${parsed.error}` };
        corrected = true;
        messages = [...original, { role: "assistant", content: r.text!.slice(0, 20_000) }, { role: "user", content: `That answer did not validate:\n${parsed.error}\nReturn the whole corrected JSON object and nothing else.` }];
        continue;
      }
      await record(r.status, r.error, false);
      if (r.status === "rate_limited") {
        if (++waits > MAX_RATE_LIMIT_WAITS) return { ok: false, error: "still rate limited after waiting" };
        const backoff = 1000 * 2 ** waits * (0.5 + Math.random());
        const wait = Math.max(backoff, r.retryAfterMs ?? 0);
        if (wait > MAX_WAIT_MS) return { ok: false, error: `rate limited for ${Math.round(wait / 1000)} seconds` };
        await sleep(wait);
        continue;
      }
      if (retried || !r.retryable) return { ok: false, error: r.error };
      retried = true;
    }
  }

  async #request(t: ModelTarget, messages: Message[]): Promise<Reply> {
    const timeoutMs = this.#o.timeoutMs ?? config.modelTimeoutMs;
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      const res = await (this.#o.fetch ?? fetch)(`${t.baseUrl}/chat/completions`, {
        method: "POST", signal,
        headers: { "content-type": "application/json", authorization: `Bearer ${t.apiKey}` },
        body: JSON.stringify({ model: t.model, messages, max_tokens: 12_000, response_format: { type: "json_object" }, ...(t.reasoning ? { reasoning: t.reasoning === "off" ? { enabled: false } : { effort: t.reasoning } } : {}) }),
      });
      const body = await res.text();
      if (res.status === 429) return { status: "rate_limited", error: "HTTP 429", retryAfterMs: retryAfter(res.headers.get("retry-after")) };
      if (!res.ok) return { status: "error", error: `HTTP ${res.status}${providerMessage(body)}`, retryable: res.status >= 500 };
      const json = JSON.parse(body) as { choices?: { message?: { content?: string | null } }[]; usage?: Usage; error?: { code?: number; message?: string } };
      // Some gateways report an upstream failure inside a 200 reply.
      if (json.error) return { status: json.error.code === 429 ? "rate_limited" : "error", error: json.error.message ?? "provider error", retryable: true };
      const text = json.choices?.[0]?.message?.content;
      if (!text) return { status: "error", error: "The model returned an empty answer.", retryable: true, usage: json.usage };
      return { status: "ok", text, usage: json.usage };
    } catch (e) {
      if (signal.aborted) return { status: "timeout", error: `No answer within ${timeoutMs / 1000} seconds`, retryable: true };
      return { status: "error", error: errorMessage(e), retryable: true };
    }
  }
}

interface Usage { prompt_tokens?: number; completion_tokens?: number; cost?: number }
type Reply =
  | { status: "ok"; text: string; usage?: Usage }
  | { status: "rate_limited" | "timeout" | "error"; error: string; retryable?: boolean; retryAfterMs?: number; usage?: Usage; text?: undefined };

/** Keeps only the message. The rest of an error body can name the account, and these records are public. */
function providerMessage(body: string): string {
  try {
    const m = (JSON.parse(body) as { error?: { message?: unknown } }).error?.message;
    return typeof m === "string" ? `: ${m.slice(0, 200)}` : "";
  } catch {
    return "";
  }
}

function retryAfter(h: string | null): number | undefined {
  if (!h) return undefined;
  const s = Number(h);
  const ms = Number.isFinite(s) ? s * 1000 : Date.parse(h) - Date.now();
  return Number.isFinite(ms) && ms > 0 ? ms : undefined;
}

export function parseAnswer<T>(text: string, schema: z.ZodType<T>): { ok: true; value: T } | { ok: false; error: string } {
  const from = text.indexOf("{");
  const to = text.lastIndexOf("}");
  if (from < 0 || to < from) return { ok: false, error: "There is no JSON object in the answer." };
  let raw: unknown;
  try {
    raw = JSON.parse(text.slice(from, to + 1));
  } catch (e) {
    return { ok: false, error: `Not valid JSON: ${errorMessage(e)}` };
  }
  const r = schema.safeParse(raw);
  return r.success ? { ok: true, value: r.data } : { ok: false, error: z.prettifyError(r.error).slice(0, 2000) };
}
