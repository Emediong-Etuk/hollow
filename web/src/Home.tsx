import { useEffect, useRef, useState } from "react";
import { ApiError, api, useOverview, useRun, type Overview, type Run } from "./api.ts";
import { REPO, VIDEOS, evalFile, evaluation as ev, fileUrl, recordedLearning } from "./data.ts";
import { BrokenRule, LiveSteps, Page, Sabotages, Strip, Tally, VerdictMark, caughtBy, plural, secs, startedBy, when } from "./parts.tsx";

function Nightly({ o }: { o: Overview | null }) {
  if (!o) return (
    <div className="waking" role="status"><i aria-hidden="true" /><h2>Waking up</h2><p>The free server sleeps when nobody is using it. It is usually ready within a minute, and this page will fill in by itself.</p></div>
  );
  return (
    <div className="status">
      <h2>Latest nightly results</h2>
      {o.databases.map((d) => (
        <section key={d.id}>
          <h3>{d.label}</h3>
          {d.latest ? (
            <>
              <VerdictMark v={d.latest.verdict} />
              <Strip checks={d.latest.checks} />
              <p>{d.latest.reasons?.[0]}</p>
              <p className="note">{startedBy(d.latest.triggered_by)}, {when(d.latest.finished_at)}. <a href={`/runs/${d.latest.id}`}>See the full run<span className="hide"> of {d.label}</span></a></p>
            </>
          ) : <p>No nightly run yet.</p>}
        </section>
      ))}
    </div>
  );
}

function Result({ run }: { run: Run }) {
  const failed = run.checks.filter((c) => c.outcome === "fail");
  const first = failed.find((c) => c.kind === "proven") ?? failed[0];
  const simple = run.row_count_check;
  return (
    <div className="versus">
      <section className="simple">
        <h3>Row-count check</h3>
        <p className="says">{!simple || simple.passed === null ? "No answer" : simple.passed ? "Passed" : "Failed"}</p>
        <p>{simple?.reason ?? "It did not run."}</p>
        <p className="note">Restores the backup and compares the number of rows in each table with the numbers recorded when the backup was made.</p>
      </section>
      <section className="ours">
        <h3>Hollow’s verdict</h3>
        {run.verdict && <VerdictMark v={run.verdict} big />}
        <Strip checks={run.checks} />
        {first ? <BrokenRule c={first} /> : run.reasons?.map((r) => <p key={r}>{r}</p>)}
        <p><a href={`/runs/${run.id}`}>{failed.length > 1 ? `See this run and the other ${plural(failed.length - 1, "failed check")}` : "See every step and check of this run"}</a></p>
      </section>
    </div>
  );
}

function Break({ o, onDone }: { o: Overview | null; onDone: () => void }) {
  const [id, setId] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const { run } = useRun(id);
  const busy = picked !== undefined && !error && run?.status !== "done";
  const out = useRef<HTMLDivElement>(null);
  useEffect(() => { if (run?.status === "done") onDone(); }, [run?.status]);
  const start = async (damage: string | null) => {
    setPicked(damage); setError(null); setId(null);
    try {
      setId((await api<{ id: string }>("/api/demo", { damage })).id);
      out.current?.scrollIntoView({ block: "nearest" });
    } catch (e) { setError(e instanceof ApiError ? e.message : "The server could not be reached. Please try again."); }
  };
  const choices: { id: string | null; label: string }[] = [...(o?.demos ?? []), { id: null, label: "Leave it healthy" }];
  return (
    <section className="band break" id="break">
      <h2>Break this backup</h2>
      <p className="lead">Pick some damage. Hollow really damages a copy of the sample shop, backs it up with pg_dump, and drills that file with its usual checks. No AI is called. It usually takes 5 to 15 seconds.</p>
      <div className="choices">
        {o ? choices.map((c) => (
          <button key={c.id ?? "healthy"} className={c.id ? "" : "healthy"} aria-pressed={picked === c.id} disabled={busy} onClick={() => void start(c.id)}>{c.label}</button>
        )) : <p>These buttons appear when the server is awake.</p>}
      </div>
      <div ref={out} className="outcome">
        <p className="hide" role="status">{error ?? (run?.status === "done" ? `Finished. Hollow says ${run.verdict?.replaceAll("_", " ").toLowerCase()}. Row-count check: ${run.row_count_check?.passed ? "passed" : "not passed"}.` : busy ? "The drill is running." : "")}</p>
        {error && <p className="problem">{error}</p>}
        {busy && !run && <p>Sending your choice.</p>}
        {run && run.status !== "done" && <LiveSteps run={run} />}
        {run?.status === "done" && <Result run={run} />}
      </div>
    </section>
  );
}

const AGENTS = {
  learn: [
    ["Inspector", "AI", "Reads the shape of your data, never its rows, and writes checks such as “a payment can’t be larger than its order”."],
    ["Saboteur", "AI", "Sees those checks and picks quiet damage that might slip past them. Code applies it to a copy."],
    ["Judge", "Plain code", "Counts what was caught. A check must catch real damage to be trusted. Survivors go back to the Inspector."],
  ],
  night: [
    ["Restorer", "Code, then AI", "Restores the backup into an empty database. It asks the AI only about an error it does not know, and can use only a few safe repairs."],
    ["Frozen checks", "Plain code", "The checks that proved themselves run as read-only queries, next to built-in ones for missing tables, old files and lost links."],
    ["Judge", "Plain code", "Gives the verdict: Safe, Hollow, or Could not verify. The AI has no say in it."],
  ],
};
const Flow = ({ steps }: { steps: string[][] }) => (
  <ol className="flow">{steps.map(([name, kind, what]) => <li key={name}><h4>{name}</h4><span className="kind">{kind}</span><p>{what}</p></li>)}</ol>
);
const How = () => (
  <section className="band" id="how">
    <h2>Four agents, and only code decides</h2>
    <h3>Once, to learn your data</h3>
    <Flow steps={AGENTS.learn} />
    <p className="loop">What survives goes back to the Inspector, for up to three rounds. Then the checks are frozen.</p>
    <h3>Every night, for each backup</h3>
    <Flow steps={AGENTS.night} />
  </section>
);

function Results() {
  const missed = ev.cases.filter((c) => c.damaged && c.hollow.verdict !== "HOLLOW");
  const word = (v: string) => ({ SAFE: "Safe", HOLLOW: "Hollow", COULD_NOT_VERIFY: "Could not verify" })[v] ?? v;
  return (
    <section className="band results" id="results">
      <h2>Hollow caught {ev.hollow.caught} of {ev.hollow.damaged} damaged backups. Counting rows caught {ev.row_count.caught}.</h2>
      <p className="lead">We made {ev.cases.length} backups that were never used for learning, and froze the checks before scoring once. Of the {ev.hollow.damaged} damaged ones, {ev.hollow.not_in_saboteur_list} use damage the Saboteur cannot choose.</p>
      <div className="pair">
        {([["Hollow", ev.hollow], ["Row-count check", ev.row_count]] as const).map(([name, s]) => (
          <section key={name}>
            <h3>{name}</h3>
            <p className="figure">{s.caught}<small> of {s.damaged} caught</small></p>
            <Tally got={s.caught} of={s.damaged} label={`${s.caught} of ${s.damaged} damaged backups caught`} />
            <dl>
              <div><dt>False alarms on healthy backups</dt><dd>{s.false_alarms} of {s.healthy}</dd></div>
              <div><dt>Could not verify</dt><dd>{s.could_not_verify}</dd></div>
              <div><dt>Median time</dt><dd>{secs(s.median_ms)}</dd></div>
              <div><dt>Slowest</dt><dd>{secs(s.slowest_ms)}</dd></div>
            </dl>
          </section>
        ))}
      </div>
      <h3>What Hollow did not catch</h3>
      <ul className="missed">{missed.map((c) => <li key={c.id}><span>{c.title}</span><b>Said {word(c.hollow.verdict).toLowerCase()}</b></li>)}</ul>
      <details><summary>All {ev.cases.length} backups</summary>
        <div className="scroll" tabIndex={0} role="region" aria-label="All evaluation backups"><table>
          <thead><tr><th scope="col">Backup</th><th scope="col">Hollow</th><th scope="col">Row counts</th></tr></thead>
          <tbody>{ev.cases.map((c) => <tr key={c.id}><td>{c.damaged ? c.title : `Healthy: ${c.title.toLowerCase()}`}</td><td>{word(c.hollow.verdict)}</td><td>{word(c.row_count.verdict)}</td></tr>)}</tbody>
        </table></div>
      </details>
      <p className="note">Scored {when(ev.run_at)} with rule set {ev.rule_set.version}. Times are from the build machine, and this free server is slower. The same project wrote the damage and the checks, and 30 backups is a small set. <a href={fileUrl(evalFile)}>Raw results</a></p>
    </section>
  );
}

function Learning({ o }: { o: Overview | null }) {
  const [rec, setRec] = useState<Run | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { void recordedLearning().then(setRec); }, []);
  const l = o?.learning;
  const go = async () => {
    try { location.href = `/runs/${(await api<{ id: string }>("/api/learn", {})).id}`; } catch (e) { setError(e instanceof ApiError ? e.message : "The server could not be reached."); }
  };
  const valid = rec?.sabotages.filter((s) => s.valid) ?? [];
  return (
    <section className="band" id="learning">
      <h2>Watch the agents learn</h2>
      <p className="lead">The Inspector writes checks for the sample shop, and the Saboteur tries to get past them. A live run usually takes four to six minutes and never changes the checks used above.</p>
      {l && (l.running ? <p><a className="button" href={`/runs/${l.running}`}>Watch the run in progress</a></p>
        : l.left > 0 ? <p><button className="button" onClick={() => void go()}>Start a live run</button> <span className="note">{l.left} of {l.per_day} left today, for all visitors</span></p>
        : <p>{l.per_day === 0 ? "Live learning is switched off right now." : "Today’s live runs are used up. They reset at midnight UTC."} Here is the latest recorded one.</p>)}
      {error && <p className="problem" role="alert">{error}</p>}
      {rec && (
        <div className="recorded">
          <p className="tag">Recorded run, {when(rec.started_at!)}</p>
          <p className="figure">{valid.filter(caughtBy).length}<small> of {valid.length} sabotages caught</small></p>
          <Sabotages list={rec.sabotages} />
          <p><a href="/runs/recorded">See its rules, rounds and model calls</a></p>
        </div>
      )}
    </section>
  );
}

export function Home() {
  const [done, setDone] = useState(0);
  const fresh = useOverview(done);
  return (
    <Page>
      <section className="band hero">
        <div>
          <h1>Hollow restores your Postgres backup every night and proves the data inside still makes sense.</h1>
          <p className="lead">It finds two problems:</p>
          <ul>
            <li><b>Broken backups.</b> Files that are cut short, out of date, missing data, or won’t restore.</li>
            <li><b>Damaged data, backed up faithfully.</b> A bug corrupted your data and the backup copied it. The restore works, and brings the damage back.</li>
          </ul>
          <p><a className="button" href="#break">Break a backup</a></p>
        </div>
        <Nightly o={fresh} />
      </section>
      <Break o={fresh} onDone={() => setDone((n) => n + 1)} />
      <How />
      <Results />
      <Learning o={fresh} />
      {VIDEOS.length > 0 && <section className="band"><h2>Videos</h2><ul>{VIDEOS.map((v) => <li key={v.title}><a href={v.url}>{v.title}</a></li>)}</ul></section>}
      <footer className="band">
        <section><h2>Limits</h2>
          <ul>
            <li>Safe lowers the risk. It is not a guarantee.</li>
            <li>It works with Postgres only, and has been tested only on small databases.</li>
            <li>The shop is made-up data. The other database is Hollow’s own history, and only row IDs are shown from it.</li>
            <li>The free server runs one drill at a time.</li>
          </ul></section>
        <section><h2>Credits</h2>
          <p>Built with Claude Code during the Zyrelyx Global AI Hackathon. NVIDIA Nemotron 3.5 Super wrote the checks, through OpenRouter’s free tier.</p>
          <p>Uses PostgreSQL, libpg-query, node-postgres, Fastify, Zod, React, Vite, TypeScript, Vitest and the Schibsted Grotesk typeface.</p>
          <p><a href={REPO}>Code on GitHub</a></p></section>
      </footer>
    </Page>
  );
}
