# Video scripts

Both videos were filmed on the live site on 29 December 2026. The drills in them are real and run at normal speed. The scripts that film them are in [`video/`](../video/).

The voice is an ElevenLabs AI voice ("Alice"). It reads exactly these words, which are also shown as captions.

## Pitch (1 min 30 s)

Your database backup ran last night, with no errors. But is the data inside it still right?

A backup can let you down in two ways. The file can be broken, and refuse to restore. Or a bug can damage your data, and the backup copies that damage perfectly. It restores fine, and brings the problem right back.

This is Hollow. It restores your backup, and checks that the data still makes sense. Let's break one. I'll move forty payments to the wrong orders.

This is really happening. The server damages a sample shop, backs it up, restores that file into an empty database, and runs its checks.

Now compare the two answers. Counting rows says passed, because nothing is missing.

Hollow says the backup is hollow, and shows exactly which orders are wrong.

How does it know what to check? One AI agent writes rules for your data. Another tries to sneak damage past them. Only rules that catch real damage are trusted. And plain code gives the verdict, never the AI.

We tested thirty backups it had never seen. Hollow caught fourteen of the twenty damaged ones. Counting rows caught four. Neither raised a false alarm.

If you'd ever have to rely on a Postgres backup, Hollow is for you.

## Technical walkthrough (2 min 33 s)

Hollow restores Postgres backups, and proves the data inside still makes sense. Let's run one for real, with no cuts.

I'll take twenty percent off thirty order totals.

The server builds a sample shop, lowers those totals, and makes a real Postgres backup. It restores that file into an empty database that only this server can reach. Then the checks run as a read-only user.

Every row count matches, so the simple check says passed. Hollow says: hollow.

This rule says a total must equal its parts, and these orders break it. Here's the check itself. An AI wrote this SQL earlier, while learning. No AI was called just now.

Every run has its own page, with each step, its timing, and every check.

So where do the checks come from? This is a recorded learning run, with its real date. The Inspector, an AI, sees the database structure and counts, never the rows, and writes rules. The Saboteur, another AI, looks for damage those rules would miss. Plain code applies that damage to a copy, and counts what gets caught.

Twenty of twenty-four sabotages were caught. These four survived, and we show them.

Rules that raise a false alarm on healthy data are thrown out, with the reason.

Now, a broken file. I'll cut the backup short.

If something fails on Hollow's own side, it answers: could not verify. It never guesses safe.

But this file really can't be restored, and Hollow says so in plain words.

The same drill checks real backups, sent by a GitHub job scheduled for every night. These two were started by hand, to test it. The shop is safe. Hollow's own database says could not verify, because no rules have been learned for it yet.

To score it fairly, we froze the rules, then tested thirty unseen backups. Hollow caught fourteen of twenty damaged ones. Counting rows caught four. Neither raised a false alarm.

It missed six, and they're all listed. Deleted payments, for example.

It's Postgres only, and tested on small databases. The code, the tests and the raw results are on GitHub. Hollow was built with Claude Code.
