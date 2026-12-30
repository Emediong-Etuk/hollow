# Hollow

*Paste each section into the matching Devpost field. Check that "Inspiration" and "What I learned" are true for you, and edit anything that isn't.*

**Tagline:** Restores your Postgres backup every night and proves the data inside still makes sense.

**Links:** <https://hollow-tndz.onrender.com> · <https://github.com/Emediong-Etuk/hollow>

## Inspiration

A backup can finish without an error, restore without an error, and still be wrong. Maybe one table's data was left out. Maybe a bad migration attached payments to the wrong orders last week, and every backup since then has faithfully copied the mistake.

The usual checks look at the exit code and count the rows. Neither would notice. I wanted a check that knows what the data is supposed to mean.

## What it does

Hollow restores a Postgres backup into an empty, throwaway database every night and gives one of three verdicts: **Safe**, **Hollow** or **Could not verify**.

It finds two kinds of problem: broken backups, and damaged data that was backed up faithfully.

You can try it on the live site. Press "Swap 40 payments to the wrong orders" and Hollow damages a copy of a sample shop, runs a real `pg_dump`, and drills the file. Every row count still matches, so a row-count check passes. Hollow names the broken rule and shows the exact orders.

Restore testing isn't new, and I don't claim it is. What's different is where the checks come from. One AI agent writes checks for your data. A second one attacks them with quiet damage. A check has to catch real damage before it can fail a backup on its own.

## How I built it

Four agents, each with one job:

- **Inspector (AI)** sees the structure of the data, never the rows, and writes rules as SQL.
- **Saboteur (AI)** sees those rules and picks damage that might slip past them. Code applies it to a copy.
- **Restorer (code first, then AI)** gets a failing restore to work, using a short list of safe repairs.
- **Judge (plain code)** decides the verdict. The AI has no say in it.

After learning, the rules are frozen. A normal nightly drill makes no model call, so the same backup gets the same verdict every time.

SQL written by an AI is untrusted, so it goes through the real Postgres parser and an allowlist, then runs as a read-only role with a time limit. Every step is saved, so a drill that is cut off by a crash starts again.

It's TypeScript, Fastify, React and Postgres 16, running on Render's free plan. GitHub Actions is set up to send the nightly backups. **I built it with Claude Code, which wrote most of the code, tests and documents from my brief.** The rules were written by NVIDIA Nemotron 3.5 Super, on OpenRouter's free tier. The voice in both videos is an ElevenLabs AI voice.

## Results

I tested Hollow on 30 backups it had never seen, and committed the rules and backups before scoring.

- **Hollow caught 14 of 20 damaged backups.** A row-count check caught 4.
- **No false alarms** on 10 healthy backups, for either one.
- Of the 10 kinds of damage the Saboteur can't choose, Hollow caught 9.

It missed six. It called four damaged backups safe: deleted payments, blanked shipping dates, a missing newest day of orders, and garbled customer names. For two more it said "Could not verify". The test is small, and the same project wrote both the damage and the checks. The raw results are in the repo.

## Challenges

- **Rules that were too strict.** One rule looked right and passed the three healthy backups it was learned from, then failed on a healthy day it hadn't seen. Now every rule for the shop must also pass 12 more healthy days.
- **Free models are unreliable.** In the first learning run, neither model answered. Hollow now retries, asks once for a correction, tries a second model, and pauses with a reason if nothing works.
- **Some damage is invisible.** If the newest day of orders is missing, it looks just like a quiet day. I list it as a known miss.

## Accomplishments

- The live demo is real. Each click makes, damages, backs up, restores and checks a database.
- Hollow backs up and drills its own history too. Two learning runs scored below the 80% I require, so it says "Could not verify" instead of "Safe".

## What I learned

A check that has never failed tells you very little. Attacking the checks showed which ones worked, and the ones that survived the attack were the interesting part.

## What's next

These are plans, not features: learning again when a schema changes, a person approving new rules, larger backups through object storage, and workers that run inside a company's own network.

## Built with

TypeScript, Node.js, PostgreSQL, Fastify, React, Vite, Zod, libpg-query, node-postgres, Vitest, Docker, Render, GitHub Actions, OpenRouter, NVIDIA Nemotron, Claude Code, ElevenLabs
