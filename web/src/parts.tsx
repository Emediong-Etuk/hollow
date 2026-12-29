import { useState, type ReactNode } from "react";
import type { Check, Outcome, Run, SabotageRow, Verdict } from "./api.ts";
import { REPO } from "./data.ts";

export const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
export const secs = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
export const startedBy = (t: string) => ({ nightly: "Nightly run", manual: "Started by hand", demo: "Demo run", visitor_learning: "Live learning run" })[t] ?? `Run from the ${t}`;

const WORDS: Record<Verdict, string> = { SAFE: "Safe", HOLLOW: "Hollow", COULD_NOT_VERIFY: "Could not verify" };
export function VerdictMark({ v, big }: { v: Verdict; big?: boolean }) {
  return (
    <span className={`verdict ${v} ${big ? "big" : ""}`}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        {v === "SAFE" && <><rect x="1" y="1" width="22" height="22" rx="3" fill="currentColor" /><path d="M6.5 12.5l4 4 7.5-9" className="cut" /></>}
        {v === "HOLLOW" && <rect x="3" y="3" width="18" height="18" rx="2" className="line" />}
        {v === "COULD_NOT_VERIFY" && <><rect x="3" y="3" width="18" height="18" rx="2" className="line dash" /><path d="M9 9.5a3 3 0 1 1 3.8 2.9c-.6.2-.8.6-.8 1.3M12 17v.1" className="line thin" /></>}
      </svg>
      {WORDS[v]}
    </span>
  );
}

const SAYS: Record<Outcome, string> = { pass: "held", fail: "broken", error: "could not run", timeout: "took too long", not_applicable: "did not apply" };
/** One block for each check: solid if it held, a hollow outline if it broke. */
export function Strip({ checks }: { checks: { title: string; outcome: Outcome }[] }) {
  if (checks.length === 0) return null;
  const n = (o: Outcome[]) => checks.filter((c) => o.includes(c.outcome)).length;
  const parts = [[n(["pass"]), "held"], [n(["fail"]), "broke"], [n(["error", "timeout"]), "could not run"], [n(["not_applicable"]), "did not apply"]] as const;
  return (
    <div className="strip" role="img" aria-label={`${plural(checks.length, "check")}: ${parts.filter(([k]) => k > 0).map(([k, w]) => `${k} ${w}`).join(", ")}`}>
      {checks.map((c, i) => <i key={i} className={c.outcome} title={`${c.title}: ${SAYS[c.outcome]}`} />)}
    </div>
  );
}
export const Tally = ({ got, of, label }: { got: number; of: number; label: string }) => (
  <div className="strip" role="img" aria-label={label}>{Array.from({ length: of }, (_, i) => <i key={i} className={i < got ? "pass" : "miss"} />)}</div>
);

const cell = (v: unknown) => (v === null || v === undefined ? "none" : typeof v === "object" ? JSON.stringify(v) : typeof v === "string" && /^\d{4}-\d\d-\d\dT/.test(v) ? v.slice(0, 16).replace("T", " ") : String(v));
export function Rows({ rows, total }: { rows: Record<string, unknown>[]; total: number }) {
  const [all, setAll] = useState(false);
  const cols = Object.keys(rows[0] ?? {});
  if (cols.length === 0) return null;
  const shown = all ? rows : rows.slice(0, 5);
  return (
    <>
      <div className="scroll" tabIndex={0} role="region" aria-label="Rows that break this rule">
        <table><thead><tr>{cols.map((c) => <th key={c} scope="col">{c.replaceAll("_", " ")}</th>)}</tr></thead>
          <tbody>{shown.map((r, i) => <tr key={i}>{cols.map((c) => <td key={c}>{cell(r[c])}</td>)}</tr>)}</tbody></table>
      </div>
      <p className="note">
        Showing {shown.length} of {plural(total, "row")}.{" "}
        {rows.length > 5 && <button className="link" onClick={() => setAll(!all)}>{all ? "Show fewer" : rows.length < total ? `Show the ${rows.length} we keep` : "Show all"}</button>}
      </p>
    </>
  );
}

export function BrokenRule({ c, open }: { c: Check; open?: boolean }) {
  return (
    <article className="broken">
      <h4>{c.plain_english ?? c.title}</h4>
      {c.kind === "unproven" && <p className="note">This rule never caught a sabotage, so on its own it can only ask for a review.</p>}
      {(c.detail || c.violations !== null) && <p>{c.detail ?? `${plural(c.violations!, "row")} broke this rule.`}</p>}
      {c.failing_rows && c.failing_rows.length > 0 && <Rows rows={c.failing_rows} total={c.violations ?? c.failing_rows.length} />}
      {c.sql && <details open={open ?? false}><summary>The check, in SQL</summary><pre><code>{c.sql}</code></pre></details>}
    </article>
  );
}

const STEPS: [string, string][] = [["receive", "Receive the file"], ["inspect", "Read its contents list"], ["restore", "Restore it into an empty database"], ["checks", "Run the checks"], ["verdict", "Decide the verdict"], ["cleanup", "Delete the restored copy"]];
export const stepName = (n: string) => STEPS.find(([k]) => k === n)?.[1] ?? n;
export function LiveSteps({ run }: { run: Run }) {
  const steps = run.steps.filter((s) => s.run === run.restarts);
  const made = steps.length > 0;
  const making = run.recipe?.damage ? "Damage the shop and back it up" : "Back up the shop";
  const next = STEPS.findIndex(([k]) => !steps.some((s) => s.name === k));
  const row = (key: string, name: string, state: "done" | "problem" | "now" | "later", note?: string) => (
    <li key={key} className={state}><b>{name}</b><span>{note ?? { done: "Done", problem: "Problem", now: "Working", later: "Waiting" }[state]}</span></li>
  );
  return (
    <ol className="steps">
      {run.recipe && row("make", making, made ? "done" : run.status === "running" ? "now" : "later", run.status === "queued" ? (run.ahead > 0 ? `${plural(run.ahead, "run")} ahead of yours` : "Starting") : undefined)}
      {STEPS.map(([k, name], i) => {
        const s = steps.find((x) => x.name === k);
        if (s) return row(k, name, s.status === "ok" ? "done" : "problem", `${s.summary} (${secs(s.ms)})`);
        if (run.status === "done") return null;
        return row(k, name, made && i === next ? "now" : "later");
      })}
    </ol>
  );
}

export const caughtBy = (s: SabotageRow) => s.caught_by_rules.length + s.caught_by_builtins.length > 0;
export function Sabotages({ list }: { list: SabotageRow[] }) {
  return (
    <ul className="sabotages">
      {list.map((s) => (
        <li key={s.sabotage_key} className={!s.valid ? "void" : caughtBy(s) ? "pass" : "miss"}>
          <i aria-hidden="true" /><span>{s.description}</span><b>{!s.valid ? "Not counted" : caughtBy(s) ? "Caught" : "Survived"}</b>
        </li>
      ))}
    </ul>
  );
}

export const Page = ({ children }: { children: ReactNode }) => (
  <>
    <a className="skip" href="#main">Skip to content</a>
    <header className="band top">
      <a className="logo" href="/"><i aria-hidden="true" />Hollow</a>
      <nav aria-label="Main"><a href="/#break">Break a backup</a><a href="/#how">How it works</a><a href="/#results">Results</a><a href="/#learning">Learning</a><a href={REPO}>Code</a></nav>
    </header>
    <main id="main">{children}</main>
  </>
);
