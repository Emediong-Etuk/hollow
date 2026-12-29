# How Hollow is built

Hollow has two jobs. **Learning** happens rarely and uses AI to write checks for one database. **Drilling** happens every night, restores a backup and runs those checks. A drill is plain code unless the restore fails with an error nobody has seen before.

## Components

| Part | What it does | Where |
|---|---|---|
| Nightly job | Makes both backups, sends them, waits for the verdicts | `.github/workflows/nightly.yml`, `src/cli/nightly-send.ts` |
| Server | API, website, live events, limits | `src/server/` |
| Runner | Works through the queue, saves every step, recovers after a crash | `src/state/runner.ts` |
| State database | Hollow's own history, on hosted Postgres 16 | `src/state/schema.sql`, `store.ts` |
| Scratch Postgres | A throwaway Postgres 16 inside the container, where backups are restored | `scripts/scratch.sh`, `src/pg/` |
| Engine | Restore, checks, sabotage, verdict | `src/engine/` |
| Agents | Prompts, schemas and call limits for the three agents that use AI. The fourth, the Judge, is `src/engine/verdict.ts` | `src/agents/` |
| Model client | Retries, one correction, fallback model, saved answers | `src/llm/client.ts` |
| Evaluation | Its own damage, kept away from the agents | `eval/` |

The server, the runner and scratch Postgres share one container, because the free host offers one small service.

## One drill, step by step

1. The nightly job runs `pg_dump` and posts the file with a bearer token and an idempotency key. Sending the same key again returns the first drill.
2. The drill is saved in the state database as `queued`, together with the file. Drills run one at a time.
3. **Receive:** the file is written to disk and hashed.
4. **Inspect:** `pg_restore --list` is compared with the tables this database should have. This catches data that was left out.
5. **Restore:** `pg_restore` loads the file into an empty scratch database. Known errors are matched by code, and at most three repairs are tried, each on a fresh database.
6. **Checks:** five built-in checks look for empty tables, an old file, a sharp drop in rows, missing constraints or indexes, and ID counters that are behind. Then the frozen rules run, each as one read-only query that returns the rows breaking the rule.
7. **Verdict:** one pure function turns the results into SAFE, HOLLOW or COULD NOT VERIFY.
8. **Cleanup:** the scratch databases are dropped and the uploaded file is deleted from the state database.

### How the verdict is made

- **HOLLOW:** the file is unreadable, it cannot be restored because of what is in it, or a built-in check or proven rule failed.
- **COULD NOT VERIFY:** nothing proved the backup bad, but something is missing. Examples are a problem on our side, a check that timed out, an unproven rule that failed, or rules that caught under 80% of their sabotages.
- **SAFE:** it restored, nothing failed, and the rules had caught at least 80% of their sabotages.

Evidence that a backup is bad always beats a problem on our side.

## The learning loop

1. Restore three healthy backups from different days.
2. The **Inspector** gets table and column names, types, counts and ranges, and proposes rules. It never gets rows, or values from text such as names and emails.
3. Every rule must pass the SQL gate and hold on every healthy backup. A rule that fails on healthy data is set aside with the reason.
4. The **Saboteur** sees the rules and picks damage from eight typed operations. Code applies each one to its own copy.
5. The **Judge** counts what was caught. A rule becomes **proven** when it catches at least one sabotage.
6. What survived goes back to the Inspector. The loop stops after three rounds, or earlier if everything is caught or a round adds nothing.
7. The rules are frozen with a SHA-256 hash. The server refuses a rule set that does not match its hash.

## State

A run moves from `queued` to `running` to `done`. Each finished step is saved before the next one starts.

| What goes wrong | What happens |
|---|---|
| The app dies during a drill | The next start queues it again, at most twice. After that it is closed as COULD NOT VERIFY |
| The app dies during learning | It starts again, but reuses every model answer already saved |
| Two copies run during a deploy | A Postgres advisory lock lets only one work on the queue |
| The state database is down | The website still loads and says it is waking up. Start-up tries again every 5 seconds |
| A model is slow, rate limited or wrong | Wait and retry, one chance to correct an invalid answer, then the fallback model, then pause with a reason |
| Scratch databases are left behind | Start-up removes them |

## Trust boundaries

**A backup can run code when it is restored.** So dumps come only from our own generator or the nightly job with its token. The public can choose from five buttons and cannot upload anything. Restores run as a role that is not a superuser, in a Postgres that listens on localhost only and has no secrets in its environment.

**AI output is untrusted.** Three separate layers protect the rule queries:

1. The real Postgres parser reads each query, and an allowlist decides which syntax, functions and types may appear. Anything not listed is refused.
2. A separate role can only read.
3. Each query runs in a read-only transaction with a 5-second limit and returns at most 50 rows.

The Saboteur and Restorer never write SQL at all. They pick typed operations, and code checks them against the real schema.

**Text in a database is untrusted.** It may contain instructions aimed at a model. Prompts mark it as data, but the layers above are the real protection.

**Hollow's own history may become public.** It holds no visitor addresses and no keys. For that database, the site shows only the IDs of failing rows. Visitor limits are kept in memory, under a salted hash.

## Choices and what they cost

| Choice | Why | Cost |
|---|---|---|
| Rules are frozen, not written during the drill | The same backup always gets the same verdict, and no model is needed at night | Rules go stale when the schema or business changes, and must be learned again |
| Rules are plain SQL | People can read them, and Postgres runs them | Some damage cannot be written as a query. Garbled names were missed in our evaluation |
| A rule must catch sabotage to count | A rule that never fires proves nothing | A useful rule can stay unproven. In our evaluation, two damaged backups got COULD NOT VERIFY instead of HOLLOW for this reason |
| Everything in one container | Fits a free plan | One drill at a time, and a restore must fit in its memory |
| The queue lives in Postgres | One less service, and it survives restarts | Fine for a few databases, but not for thousands |
| Uploaded files wait in the state database | They survive a restart | Files are limited to 5 MB |

## Scaling to many databases (a plan, not built)

None of this exists yet.

1. **Store files in object storage** and keep only a link in the database. This removes the 5 MB limit.
2. **Separate the workers from the server.** Each drill would get its own short-lived container with its own Postgres, sized for the backup. The queue table would hand out work with `FOR UPDATE SKIP LOCKED`.
3. **Run the workers inside the customer's network**, so data never leaves it and only verdicts and row IDs come back.
4. **Learn again when the schema changes**, and ask a person to approve the new rules.
5. **Sample very large tables** for expensive rules, and say so in the verdict.

Model cost would grow with the number of schemas and how often they change, not with the number of nights, because a normal drill calls no model.
