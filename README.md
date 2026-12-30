# Hollow

**Hollow restores your Postgres backup every night and proves the data inside still makes sense.**

**Try it: <https://hollow-tndz.onrender.com>**

It finds two different problems:

1. **Broken backups:** truncated files, missing table data, stale files, failed restores.
2. **Damaged data that was backed up faithfully:** a bad migration or app bug corrupted the live data, and the backup copied it. The backup tool did its job, but restoring it brings the damage back.

Other tools already test restores, and some count rows afterwards. Hollow's claim is narrower: its checks are written for your data, and proven by sabotage. An AI-written rule that has never caught deliberate damage cannot fail a backup on its own.

## Judges, start here

No account, key or setup is needed. Steps 1 to 4 take about a minute.

1. Open the [live site](https://hollow-tndz.onrender.com). It runs on a free server that sleeps when idle, so the first visit can take about a minute.
2. Press **Swap 40 payments to the wrong orders**. Hollow damages a copy of a sample shop, backs it up with `pg_dump`, and drills that file.
3. Compare the two answers. The row-count check passes, because no row is missing. Hollow says **HOLLOW** and lists the exact orders.
4. Press **Leave it healthy** to see a **SAFE** result.
5. Open the [recorded learning run](https://hollow-tndz.onrender.com/runs/recorded) to see the agents' work: every rule, sabotage, survivor and model call. [This one](https://hollow-tndz.onrender.com/runs/8ecd5eb4-7e26-43c2-ace3-bf891b299a75) ran live on the site on 30 December. A live run depends on free models with a small daily limit. When they don't answer, it stops and says why.

| To check | Look at |
|---|---|
| Agents and orchestration | [`agents.ts`](src/agents/agents.ts), [`learn.ts`](src/engine/learn.ts) |
| Limits on what AI-written SQL can do | [`sql-gate.ts`](src/engine/sql-gate.ts) |
| Who decides the verdict (code, not AI) | [`verdict.ts`](src/engine/verdict.ts) |
| State, queue and crash recovery | [`runner.ts`](src/state/runner.ts), [`store.ts`](src/state/store.ts) |
| Model retries, fallback and limits | [`client.ts`](src/llm/client.ts) |
| Results, including what it missed | [Measured results](#measured-results) |
| Tests and the evaluation, run on GitHub | [Actions](https://github.com/Emediong-Etuk/hollow/actions/workflows/tests.yml) |

## How it works

```mermaid
flowchart LR
  subgraph learn["Once, to learn your data"]
    I["Inspector (AI)<br>writes checks"] --> S["Saboteur (AI)<br>damages copies"] --> J1["Judge (code)<br>counts what was caught"]
    J1 -- "what survived" --> I
  end
  J1 --> F[("Frozen rules")]
  subgraph night["Every night, for each backup"]
    B["pg_dump"] --> R["Restorer (code, then AI)<br>restores and repairs"] --> C["Checks (code)<br>read-only SQL"] --> J2["Judge (code)<br>gives the verdict"]
  end
  F --> C
  J2 --> V["SAFE, HOLLOW or<br>COULD NOT VERIFY"]
```

| Agent | Job | What it can do |
|---|---|---|
| Inspector | Writes checks as SQL that finds rows breaking a rule | Sees structure, counts and ranges, never rows. Its SQL must pass a parser and an allowlist |
| Saboteur | Looks for damage those checks would miss | Picks from eight typed operations. Code applies them to a copy |
| Restorer | Gets a failing restore to work | Picks one of four safe repairs or gives up. Asked only about errors the code does not know |
| Judge | Decides the verdict | Plain code, no model |

**The AI never decides the verdict**, and a normal nightly drill makes no model call. More detail, including the trust boundaries, is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## When things go wrong

- **The app dies during a drill:** the drill starts again, at most twice, then ends as COULD NOT VERIFY.
- **A model is down, slow or wrong:** Hollow waits and retries, allows one correction, tries a second model, then pauses with a reason. Drills keep working.
- **The problem is on our side:** a timeout or a full disk gives COULD NOT VERIFY, never HOLLOW or SAFE.
- **The nightly job repeats a request:** the same key returns the same drill.

## Measured results

### Evaluation

30 shop backups that were never used for learning: 20 damaged and 10 healthy. The rules, backups, scoring code and file hashes were [committed](eval/manifest.json) before the first scored run. No model is called.

| | Hollow | Row-count check |
|---|---|---|
| Damaged backups caught | 14 of 20 | 4 of 20 |
| ...of a kind the Saboteur cannot choose | 9 of 10 | 4 of 10 |
| False alarms on healthy backups | 0 of 10 | 0 of 10 |
| COULD NOT VERIFY | 2 | 0 |
| Median / slowest time | 0.16 s / 0.26 s | 0.12 s / 0.14 s |

[Raw results](eval/results/set-1-2026-12-29T16-49-22-149Z.json). Times are from the build machine.

**What Hollow got wrong.** It said SAFE for four damaged backups: 30 deleted payments, 25 blanked shipping dates, a missing newest day of orders, and 50 garbled customer names. It said COULD NOT VERIFY for two more: shipping times moved back three days, and delivered orders set back to paid. Those two do not count as caught.

**The row-count check** passes if the restore worked and every table has the number of rows recorded when the backup was made. Damage that happened before the backup is already in those recorded numbers, so this check cannot see it. For the old file we compared against that night's real counts, which helps it.

**Limits of this test.** The same project wrote the damage and the checks, the shop is generated, and 30 backups is a small set. Commit `ec4b628` says it contains the backups, but they were added in the next commit, `922ee58`, still before any scoring.

### The live site

A [check of the live site](runs/live-check-2026-12-29T17-22-28-106Z.json) pressed all five buttons. All five verdicts were right, no model was called, and no scratch database was left behind. The drills took 5.0 to 15.2 seconds on the free server.

### Learning

| Run on the sample shop | Sabotages caught | What changed before it |
|---|---|---|
| [First](runs/learn-2026-12-29T15-09-13-016Z.json) | 25 of 34 | Nothing |
| [Second](runs/learn-2026-12-29T15-11-50-643Z.json) | 20 of 24 | The Inspector sees aggregates of the rows its rejected rules flagged, and repeated damage counts once |

The two scores use different sabotages, so they are not a like-for-like comparison. Scores vary from run to run: a [live run on the site](runs/live-learn-2026-12-30T00-11-54-902Z.json) on 30 December caught 14 of 27 in 6 minutes. That is why rules are frozen after a good run, and never swapped automatically. The second run made the rules in use. They were then [tested on 12 more healthy days](runs/refreeze-2026-12-29T15-56-09-250Z.json): one rule raised a false alarm and was set aside, and the score stayed at 20 of 24. An [earlier attempt](runs/learn-2026-12-29T15-05-29-963Z.json) stopped cleanly because neither free model answered.

### Nightly runs

A [GitHub Actions workflow](.github/workflows/nightly.yml) is scheduled to back up two databases every night, the sample shop and Hollow's own history, and sends both to the live site. The job fails unless the verdict is SAFE. The one exception is Hollow's own database while it has no rules: that shows a warning. The [first complete run](https://github.com/Emediong-Etuk/hollow/actions/runs/52567254270) was started by hand. The shop was SAFE. GitHub marks that run as failed, because it was made before the exception existed. A [second run](https://github.com/Emediong-Etuk/hollow/actions/runs/52600266482), also by hand, gave the same verdicts and shows the warning.

The [first scheduled run](https://github.com/Emediong-Etuk/hollow/actions/runs/52725291446) happened on 30 December, with the same two verdicts: [shop](https://hollow-tndz.onrender.com/runs/924b1791-1d4a-4305-9fc6-54351ecbda1e), [Hollow's own history](https://hollow-tndz.onrender.com/runs/5eb98fe3-9518-45b1-95af-e2f54ec9a45f). GitHub starts scheduled jobs late, and can skip them. That day it never started the 02:47 UTC try, and a run began at 09:53. So the job has three tries a day, and a day is counted only once.

**Hollow's own history was COULD NOT VERIFY**, because it has no rules in use yet. Two learning runs were not good enough. The [first](runs/learn-hollow-2026-12-29T16-00-27-355Z.json) caught 15 of 22, and the [second](runs/learn-hollow-2026-12-30T00-07-48-578Z.json) 13 of 21, both below the 80% needed. In the first, one proven rule was wrong: it did not know that Hollow keeps at most 50 example rows. The backups it learned from came from real activity on a local copy, minutes apart, because no nightly history existed yet.

## Run it yourself

You need Node 22.18 or later and the Postgres 16 server programs. On Debian or Ubuntu they are in the package `postgresql-16`. If they are not in `/usr/lib/postgresql/16/bin`, set `PG_BIN`.

```bash
git clone https://github.com/Emediong-Etuk/hollow && cd hollow
npm ci
npm run scratch:up
npm test
npm run eval
```

`npm run eval` repeats the evaluation and saves a new result file. To drill a backup from the command line:

```bash
npm run shop:dump -- --as-of 2026-12-28 --damage swap_payments
npm run drill -- .work/shop-2026-12-28-swap_payments.dump
```

To run the website, set `STATE_DATABASE_URL` to an empty Postgres 16 database, then:

```bash
npm run build
npm start
```

Every setting is explained in [.env.example](.env.example). Models are needed only for learning (`npm run learn`) and for restore errors the code does not know. `render.yaml` describes the free Render setup.

## Tests

[![Tests](https://github.com/Emediong-Etuk/hollow/actions/workflows/tests.yml/badge.svg)](https://github.com/Emediong-Etuk/hollow/actions/workflows/tests.yml)

`npm test` runs against real Postgres. The tests cover every verdict rule, the SQL gate, each kind of sabotage, truncated and foreign files, restore repairs, a process killed mid-drill, two copies of the app, model failures with a fake provider, and the web API. One test makes sure nothing the agents use refers to the evaluation. GitHub runs them on every push, repeats the evaluation, and fails if any verdict differs from the published one.

## Limits

- Postgres only, and tested only on small databases. Uploads are limited to 5 MB.
- Rules can miss damage they were not written for.
- Losing only the newest day of orders is missed. In this data it looks the same as a quiet day.
- Rules can be too strict, and raise a false alarm on healthy data that the learning backups did not cover.
- A SAFE verdict lowers the risk. It is not a guarantee.
- The state database is on a free plan that ends on 28 January 2027.

## Credits and disclosures

- **Claude Code** wrote most of the code, tests and documents, working from a detailed brief and with decisions by the project's owner.
- **ElevenLabs** made the AI voice ("Alice") in the two videos. Claude Code wrote their narration and filmed them on the live site.
- **NVIDIA Nemotron 3.5 Super** wrote the rules and chose the sabotages, through OpenRouter's free tier. **Google Gemma 4 31B** is set up as the fallback.
- **Libraries:** PostgreSQL, Fastify, libpg-query, node-postgres, Zod, React, Vite, TypeScript and Vitest.
- **Typeface:** Schibsted Grotesk, SIL Open Font License.
- No template was used. The sample shop is generated, and contains no real people.
- All code was written during the hackathon.

## Licence

[MIT](LICENSE)
