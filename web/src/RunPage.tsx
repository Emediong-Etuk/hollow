import { useEffect, useState } from "react";
import { useRun, type Run } from "./api.ts";
import { fileUrl, recordedLearning } from "./data.ts";
import { BrokenRule, LiveSteps, Page, Sabotages, Strip, VerdictMark, caughtBy, plural, secs, startedBy, stepName, when } from "./parts.tsx";

const NAMES: Record<string, string> = { shop: "Sample shop", hollow: "Hollow’s own history" };

function Drill({ run }: { run: Run }) {
  const failed = run.checks.filter((c) => c.outcome !== "pass" && c.outcome !== "not_applicable");
  const skipped = run.checks.filter((c) => c.outcome === "not_applicable");
  const held = run.checks.filter((c) => c.outcome === "pass");
  return (
    <>
      {run.verdict && <section className="band"><VerdictMark v={run.verdict} big /><Strip checks={run.checks} />
        <ul>{run.reasons?.map((r) => <li key={r}>{r}</li>)}</ul>
        {!!run.warnings?.length && <><h3>Needs a look</h3><ul>{run.warnings.map((w) => <li key={w}>{w}</li>)}</ul></>}
        {run.row_count_check && <p className="note">Row-count check: {run.row_count_check.passed === null ? "no answer" : run.row_count_check.passed ? "passed" : "failed"}. {run.row_count_check.reason}</p>}
      </section>}
      {failed.length > 0 && <section className="band"><h2>Checks that did not hold</h2>{failed.map((c) => <BrokenRule key={c.check_key} c={c} />)}</section>}
      <section className="band"><h2>Repairs</h2>
        {run.repairs?.length ? <><p>A real recovery would need these too.</p><ul>{run.repairs.map((r, i) => <li key={i}><code>{typeof r === "string" ? r : JSON.stringify(r)}</code></li>)}</ul></> : <p>None were needed.</p>}</section>
      {held.length > 0 && <section className="band"><h2>{plural(held.length, "check")} held</h2>
        {held.map((c) => <details key={c.check_key}><summary>{c.title} <span className="note">{c.kind === "builtin" ? "built in" : c.kind}{c.ms !== null && `, ${secs(c.ms)}`}</span></summary>
          {c.plain_english && <p>{c.plain_english}</p>}{c.detail && <p>{c.detail}</p>}{c.sql && <pre><code>{c.sql}</code></pre>}</details>)}</section>}
      {skipped.length > 0 && <section className="band"><h2>Did not apply</h2><ul>{skipped.map((c) => <li key={c.check_key}>{c.title}. <span className="note">{c.detail}</span></li>)}</ul></section>}
    </>
  );
}

function Learned({ run }: { run: Run }) {
  const s = run.summary;
  const valid = run.sabotages.filter((x) => x.valid);
  const survivors = valid.filter((x) => !caughtBy(x));
  if (!s) return null;
  return (
    <>
      <section className="band"><p className="figure">{valid.filter(caughtBy).length}<small> of {valid.length} sabotages caught</small></p><p>{s.stopped_because.replace(/\.$/, "")}.</p>
        <ul>{s.rounds.map((r) => <li key={r.round}>Round {r.round}: {plural(r.new_rules, "new rule")}, {plural(r.new_sabotages, "new sabotage")}, {r.caught} of {r.valid} caught so far, {secs(r.ms)}</li>)}</ul></section>
      {survivors.length > 0 && <section className="band"><h2>What survived</h2><Sabotages list={survivors} /></section>}
      {run.sabotages.length > 0 && <section className="band"><h2>Every sabotage</h2><Sabotages list={run.sabotages} /></section>}
      {s.rule_set && <section className="band"><h2>{plural(s.rule_set.rules.length, "rule")} kept</h2>
        {s.rule_set.rules.map((r) => <details key={r.id}><summary>{r.title} <span className="note">{r.proven ? `proven, caught ${r.caught}` : "unproven"}</span></summary><p>{r.plain_english}</p><pre><code>{r.sql}</code></pre></details>)}</section>}
      {s.rejected_rules.length > 0 && <section className="band"><h2>{plural(s.rejected_rules.length, "rule")} set aside</h2>
        <ul>{s.rejected_rules.map((r, i) => <li key={i}>{r.rule.title}. <span className="note">{r.reason}</span></li>)}</ul></section>}
    </>
  );
}

export function RunPage({ id }: { id: string }) {
  const recorded = id === "recorded";
  const live = useRun(recorded ? null : id);
  const [saved, setSaved] = useState<Run | null>(null);
  useEffect(() => { if (recorded) void recordedLearning().then(setSaved); }, [recorded]);
  const run = recorded ? saved : live.run;
  if (!run) return <Page><section className="band"><h1>{live.error ?? "Loading this run"}</h1>{live.error ? <p><a href="/">Back to the main page</a></p> : <p role="status">If the free server was asleep, it is waking up now. That can take a minute.</p>}</section></Page>;
  const took = run.finished_at && run.started_at ? Date.parse(run.finished_at) - Date.parse(run.started_at) : null;
  const download = run.recorded_file ? fileUrl(run.recorded_file) : `/api/drills/${run.id}`;
  return (
    <Page>
      <section className="band runhead">
        <p><a href="/">Back to the main page</a></p>
        <h1>{run.kind === "learn" ? "Learning run" : "Backup drill"}: {NAMES[run.database_id] ?? run.database_id}</h1>
        {recorded && <p className="tag">Recorded run, {when(run.started_at!)}. Its rules were later tested on more healthy days, and one was set aside.</p>}
        <dl className="facts">
          <div><dt>Started</dt><dd>{when(run.started_at ?? run.queued_at)}</dd></div>
          <div><dt>How</dt><dd>{startedBy(run.triggered_by)}</dd></div>
          {took !== null && <div><dt>Took</dt><dd>{secs(took)}</dd></div>}
          {run.backup_time && <div><dt>Backup from</dt><dd>{when(run.backup_time)}</dd></div>}
          {run.bytes !== null && <div><dt>File size</dt><dd>{run.bytes.toLocaleString()} bytes</dd></div>}
          {run.rule_set_version !== null && <div><dt>Rule set</dt><dd>Version {run.rule_set_version}, {run.caught} of {run.valid} sabotages caught</dd></div>}
          {run.restarts > 0 && <div><dt>Restarts</dt><dd>{run.restarts}</dd></div>}
        </dl>
        {run.status === "done" && <p><a className="button" href={download} {...(recorded ? {} : { download: `hollow-${run.id}.json` })}>{recorded ? "Open the JSON file" : "Download as JSON"}</a></p>}
      </section>
      {run.status !== "done" && <section className="band"><h2 role="status">{run.status === "queued" ? "Waiting to start" : "Running now"}</h2>{run.kind === "drill" && <LiveSteps run={run} />}</section>}
      {run.kind === "drill" ? run.status === "done" && <Drill run={run} /> : <Learned run={run} />}
      {run.steps.length > 0 && (run.status === "done" || run.kind === "learn") && <section className="band"><h2>Every step</h2>
        <ol className="log">{run.steps.map((s, i) => <li key={i}>{run.kind === "drill" && <b>{stepName(s.name)} <span className="note">{secs(s.ms)}{s.run > 0 && `, after restart ${s.run}`}</span></b>}<span>{s.summary}</span></li>)}</ol></section>}
      <section className="band"><h2>Model calls</h2>
        {run.model_calls.length === 0 ? <p>None. {run.kind === "drill" && "This drill used only code."}</p> : <div className="scroll" tabIndex={0} role="region" aria-label="Model calls"><table>
          <thead><tr>{["For", "Model", "Try", "Result", "Tokens in", "Tokens out", "Time"].map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
          <tbody>{run.model_calls.map((m, i) => <tr key={i}><td>{m.purpose}</td><td>{m.model}</td><td>{m.attempt}</td><td>{m.status}</td><td>{m.input_tokens ?? "unknown"}</td><td>{m.output_tokens ?? "unknown"}</td><td>{secs(m.ms)}</td></tr>)}</tbody></table></div>}</section>
    </Page>
  );
}
