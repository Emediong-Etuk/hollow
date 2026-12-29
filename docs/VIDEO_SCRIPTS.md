# Video scripts

**Before recording**

- Open the site a few minutes early, so the free server is awake.
- Use a private window at 1280 × 720 or larger, with zoom at 125%.
- Drills usually take 5 to 15 seconds. Don't cut them out of the walkthrough.
- If a number on screen differs from the script, say what's on screen.
- Set both videos to public or unlisted, and test the links in a private window.

## Pitch (about 75 seconds)

| Time | On screen | Say |
|---|---|---|
| 0:00 | Top of the main page | "Your database backup ran last night. No errors. But would you bet your company on what's inside it?" |
| 0:08 | Scroll slowly past the two problems | "A backup can be broken. Or worse, a bug can damage your data, and the backup copies the damage perfectly. The restore works, and brings the problem right back." |
| 0:20 | "Break this backup". Press **Swap 40 payments to the wrong orders** | "This is Hollow. I'm going to attach forty payments to the wrong orders, then take a real backup." |
| 0:28 | Live steps running | "It's now restoring that file into an empty database and running checks written for this shop." |
| 0:40 | The two results side by side | "Counting rows says it passed, because nothing is missing. Hollow says it's hollow, and shows me exactly which orders are wrong." |
| 0:52 | "How it works" diagram | "One AI agent writes the checks. Another tries to sneak damage past them. Only checks that catch something are trusted, and plain code makes the final call." |
| 1:03 | Results section | "On thirty backups it had never seen, Hollow caught fourteen of twenty damaged ones. Counting rows caught four. Neither raised a false alarm." |
| 1:13 | Top of the page | "If you run Postgres and you'd have to rely on a backup, Hollow is for you." |

## Technical walkthrough (under 3 minutes)

| Time | On screen | Say |
|---|---|---|
| 0:00 | Main page | "Hollow restores Postgres backups and proves the data still makes sense. Here's one full run, without cuts." |
| 0:08 | Press **Take 20% off 30 order totals** and let it run | "The server builds a sample shop, lowers thirty order totals, and runs a real pg_dump. The file is read, then restored into an empty Postgres that only this container can reach. Then the checks run as a read-only user." |
| 0:32 | The result. Open "The check, in SQL" | "The row counts match. But this rule says a total must equal its parts, and here are the orders that break it. An AI wrote this SQL earlier. No AI was called just now." |
| 0:50 | "See this run" page, scroll through steps and checks | "Every step, check and timing is saved, and I can download it." |
| 1:00 | "Watch the agents learn", then its recorded run page | "This is a recorded learning run, with its real date. The Inspector sees structure and counts, never rows. The Saboteur sees the rules and looks for gaps. Twenty of twenty-four sabotages were caught, and these four survived." |
| 1:25 | Same page, "rules set aside" | "Rules that fail on healthy data are set aside, with the reason. Every query goes through the real Postgres parser and an allowlist first." |
| 1:40 | Main page. Press **Cut the backup file short** | "Now a failure. This file is cut short, so it can't restore. Hollow says so in plain words. If the problem were on our side, it would say 'Could not verify', never 'Safe'." |
| 2:00 | "Latest nightly results", then the nightly workflow on GitHub | "Every night, GitHub Actions backs up two databases: the shop, and Hollow's own history." *Then read out both verdicts as shown.* |
| 2:18 | Results section, then "What Hollow did not catch" | "I froze the rules and thirty unseen backups before scoring. Hollow caught fourteen of twenty damaged ones, and counting rows caught four. It missed six, and here they are. It missed deleted payments, for example." |
| 2:42 | Limits | "It's Postgres only, and tested on small databases. Safe lowers the risk. It isn't a guarantee." |
| 2:50 | Repo page | "The code, the raw results and the tests are all in the repo. I built it with Claude Code." |

**If you only have time for one**, record the walkthrough.
