import { useEffect, useState } from "react";

export type Verdict = "SAFE" | "HOLLOW" | "COULD_NOT_VERIFY";
export type Outcome = "pass" | "fail" | "error" | "timeout" | "not_applicable";
export interface Check {
  check_key: string; kind: "builtin" | "proven" | "unproven"; title: string; outcome: Outcome; violations: number | null;
  failing_rows: Record<string, unknown>[] | null; detail: string | null; ms: number | null; plain_english: string | null; sql: string | null; severity: string | null;
}
export interface StepRow { run: number; name: string; status: string; started_at: string; ms: number; summary: string }
export interface SabotageRow { sabotage_key: string; round: number; description: string; rows_changed: number; valid: boolean; invalid_reason?: string | null; caught_by_rules: string[]; caught_by_builtins: string[] }
export interface ModelCallRow { purpose: string; target: string; model: string; attempt: number; status: string; input_tokens: number | null; output_tokens: number | null; cost_usd: number | string | null; ms: number; error: string | null }
export interface LearnedRule { id: string; title: string; plain_english: string; sql: string; proven: boolean; caught: number }
export interface LearnSummary {
  stopped_because: string;
  rounds: { round: number; new_rules: number; new_sabotages: number; caught: number; valid: number; ms: number }[];
  rejected_rules: { rule: { title: string }; round: number; status: string; reason: string }[];
  rule_set: { mutation: { caught: number; valid: number }; rules: LearnedRule[] } | null;
}
export interface Run {
  id: string; kind: "drill" | "learn"; database_id: string; triggered_by: string; status: "queued" | "running" | "done"; verdict: Verdict | null;
  reasons: string[] | null; warnings: string[] | null; ahead: number; restarts: number;
  row_count_check: { passed: boolean | null; reason: string } | null; repairs: unknown[] | null; summary: LearnSummary | null;
  queued_at: string; started_at: string | null; finished_at: string | null; backup_time: string | null; bytes: number | null; file_sha256: string | null;
  recipe: { damage: string | null } | null; rule_set_version: number | null; caught: number | null; valid: number | null;
  steps: StepRow[]; checks: Check[]; sabotages: SabotageRow[]; model_calls: ModelCallRow[];
  /** Set only for a learning run read from a file in the repository. */
  recorded_file?: string;
}
export interface Overview {
  databases: {
    id: string; label: string; is_sample: boolean; rule_set_version: number | null; caught: number | null; valid: number | null;
    latest: { id: string; verdict: Verdict; triggered_by: string; reasons: string[] | null; finished_at: string; backup_time: string | null; checks: { title: string; outcome: Outcome }[] } | null;
  }[];
  demos: { id: string; label: string }[];
  learning: { per_day: number; left: number; running: string | null };
}

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
export async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => null) as { error?: string } | null;
  if (!res.ok || data === null) throw new ApiError(res.status, data?.error ?? "The server did not answer properly.");
  return data as T;
}

/** The overview. Null while the server is asleep or starting, in which case it keeps trying. */
export function useOverview(refresh: unknown): Overview | null {
  const [o, set] = useState<Overview | null>(null);
  useEffect(() => {
    let on = true;
    let timer: number | undefined;
    const load = () => api<Overview>("/api/overview").then((x) => { if (on) set(x); }, () => { if (on) timer = window.setTimeout(load, 3000); });
    void load();
    return () => { on = false; clearTimeout(timer); };
  }, [refresh]);
  return o;
}

/** Follows one run until it is done: server-sent events first, and polling if they fail. */
export function useRun(id: string | null): { run: Run | null; error: string | null } {
  const [state, set] = useState<{ id: string | null; run: Run | null; error: string | null }>({ id: null, run: null, error: null });
  useEffect(() => {
    if (!id) return;
    let on = true;
    let timer: number | undefined;
    const path = `/api/drills/${encodeURIComponent(id)}`;
    const take = (run: Run) => { if (on) set({ id, run, error: null }); return run.status === "done"; };
    const poll = () => api<Run>(path).then(
      (r) => { if (!take(r) && on) timer = window.setTimeout(poll, 1500); },
      (e: unknown) => {
        if (!on) return;
        if (e instanceof ApiError && (e.status === 404 || e.status === 400)) set({ id, run: null, error: "There is no run with this address." });
        else timer = window.setTimeout(poll, 3000);
      });
    const events = new EventSource(`${path}/events`);
    events.onmessage = (m) => { if (take(JSON.parse(m.data as string) as Run)) events.close(); };
    events.onerror = () => { events.close(); void poll(); };
    return () => { on = false; events.close(); clearTimeout(timer); };
  }, [id]);
  return state.id === id ? state : { run: null, error: null };
}
