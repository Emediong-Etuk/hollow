# Hollow

Hollow restores your Postgres backup every night and proves the data inside still makes sense.

It finds two different problems:

1. **Broken backups:** truncated files, missing table data, stale files, failed restores.
2. **Damaged data that was backed up faithfully:** a bad migration or app bug corrupted the live data, and the backup copied it. The backup tool did its job, but restoring it brings the damage back.

Other tools already test restores, and some count rows afterwards. Hollow's claim is narrower: its checks are written for your data, and each one has to catch deliberate damage before it counts.

**Status: in progress.** The website is live at <https://hollow-tndz.onrender.com>, where you can break a sample backup and watch the drill. The nightly workflow has run once, [started by hand](https://github.com/Emediong-Etuk/hollow/actions/runs/52567254270): the sample shop was SAFE, and Hollow's own database was COULD NOT VERIFY because it has no rules yet. The first evaluation is [below](#evaluation).

It runs on free plans: the first visit after a quiet spell takes about a minute, and the state database expires on 28 January 2027.

## Try it from the command line

Needs Node 22.18 or later and the Postgres 16 server programs.

```bash
npm ci
npm run scratch:up
npm run shop:dump -- --as-of 2026-12-28
npm run shop:dump -- --as-of 2026-12-28 --damage swap_payments
npm run drill -- .work/shop-2026-12-28.dump
npm run drill -- .work/shop-2026-12-28-swap_payments.dump
```

The first drill says SAFE. The second says HOLLOW, although every row count is the same. Neither calls a model.

`npm run learn` writes new rules, and needs the model settings in `.env.example`. `npm test` runs the tests against the scratch Postgres.

To run the website, set `STATE_DATABASE_URL` to an empty Postgres 16 database, then run `npm run build` and `npm start`. Live learning is off unless a model is set up.

## Measured so far

Both learning runs are kept in `runs/`, on sample data with free models.

| Run | Sabotages caught | What changed before it |
|---|---|---|
| [First](runs/learn-2026-12-29T15-09-13-016Z.json) | 25 of 34 | Nothing |
| [Second](runs/learn-2026-12-29T15-11-50-643Z.json) | 20 of 24 | The Inspector sees aggregates of the rows its rejected rules flagged, and repeated damage counts once |

The second run made the rules in use. They were then [tested on 12 more healthy days](runs/refreeze-2026-12-29T15-56-09-250Z.json) of the same shop. One rule raised a false alarm and was set aside, and the score stayed at 20 of 24. The two scores use different sabotages, so they are not a like-for-like comparison. An [earlier attempt](runs/learn-2026-12-29T15-05-29-963Z.json) stopped cleanly because neither free model answered.

**Hollow's own database:** the [first learning run](runs/learn-hollow-2026-12-29T16-00-27-355Z.json) caught 15 of 22. Those rules are not in use, because the score is below 80% and one proven rule was wrong: it did not know that Hollow keeps at most 50 example rows. Until better rules are learned, drills of this database say COULD NOT VERIFY. The baselines came from real activity on a local copy, minutes apart, because no nightly history existed yet.

**Memory and speed:** the container peaked at 172 MiB while running two drills under a 512 MB and 0.1 CPU limit. The drills took 9 and 15 seconds.

### Evaluation

30 shop backups that were never used for learning: 20 damaged and 10 healthy. The rules, backups, scoring code and file hashes were [committed](eval/manifest.json) before the first scored run. No model is called. Repeat it with `npm run eval`.

| | Hollow | Row-count check |
|---|---|---|
| Damaged backups caught | 14 of 20 | 4 of 20 |
| ...of a kind the Saboteur cannot choose | 9 of 10 | 4 of 10 |
| False alarms on healthy backups | 0 of 10 | 0 of 10 |
| COULD NOT VERIFY | 2 | 0 |
| Median / slowest time | 0.16 s / 0.26 s | 0.12 s / 0.14 s |

[Raw results](eval/results/set-1-2026-12-29T16-49-22-149Z.json). Times are from the build machine. The free server is much slower.

**What Hollow got wrong.** It said SAFE for four damaged backups: 30 deleted payments, 25 blanked shipping dates, a missing newest day of orders, and 50 garbled customer names. It said COULD NOT VERIFY for two more: shipping times moved back three days, and delivered orders set back to paid. Those two do not count as caught.

**The row-count check** passes if the restore worked and every table has the number of rows recorded when the backup was made. Damage that happened before the backup is already in those recorded numbers, so this check cannot see it. For the old file we compared against that night's real counts, which helps it.

**Limits of this test.** The same project wrote the damage and the checks, the shop is generated, and 30 backups is a small set. Commit `ec4b628` says it contains the backups, but they were added in the next commit, `922ee58`, still before any scoring.

## Known limits

- Postgres only, and tested only on small databases.
- Rules can miss damage they were not written for. The surviving sabotages are listed in the run files.
- Losing only the newest day of orders is missed. In this data it looks the same as a quiet day, and such days are normal.
- Rules can be too strict, and raise a false alarm on healthy data that the baselines did not cover.
- SAFE lowers the risk. It is not a guarantee.

## Credits

Built with Claude Code. Rules were written by NVIDIA Nemotron 3.5 Super (free tier, through OpenRouter). Uses PostgreSQL, Fastify, libpg-query, node-postgres, Zod, React, Vite, TypeScript, Vitest and the Schibsted Grotesk typeface (SIL Open Font License).
