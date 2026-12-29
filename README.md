# Hollow

Hollow restores your Postgres backup every night and proves the data inside still makes sense.

It finds two different problems:

1. **Broken backups:** truncated files, missing table data, stale files, failed restores.
2. **Damaged data that was backed up faithfully:** a bad migration or app bug corrupted the live data, and the backup copied it. The backup tool did its job, but restoring it brings the damage back.

Other tools already test restores, and some count rows afterwards. Hollow's claim is narrower: its checks are written for your data, and each one has to catch deliberate damage before it counts.

**Status: in progress.** The command-line loop, failure handling and saved state work. The website, nightly runs and evaluation are not built yet.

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

## Measured so far

Both learning runs are kept in `runs/`, on sample data with free models.

| Run | Sabotages caught | What changed before it |
|---|---|---|
| [First](runs/learn-2026-12-29T15-09-13-016Z.json) | 25 of 34 | Nothing |
| [Second](runs/learn-2026-12-29T15-11-50-643Z.json) | 20 of 24 | The Inspector sees aggregates of the rows its rejected rules flagged, and repeated damage counts once |

The second run made the rules in use. The two scores use different sabotages, so they are not a like-for-like comparison. An [earlier attempt](runs/learn-2026-12-29T15-05-29-963Z.json) stopped cleanly because neither free model answered.

The independent evaluation on unseen backups: not measured yet.

## Known limits

- Postgres only, and tested only on small databases.
- Rules can miss damage they were not written for. The surviving sabotages are listed in the run files.
- The rules can be too strict. In a quick check on six other healthy sample shops, five came back SAFE, and one came back COULD NOT VERIFY because an unproven rule did not allow for a new free order.
- SAFE lowers the risk. It is not a guarantee.

## Credits

Built with Claude Code. Rules were written by NVIDIA Nemotron 3.5 Super (free tier, through OpenRouter). Uses PostgreSQL, libpg-query, node-postgres, Zod, TypeScript and Vitest.
