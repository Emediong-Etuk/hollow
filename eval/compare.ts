/** Compares the newest evaluation result with the published one, and fails if any verdict differs. Times are ignored. */
import { readFile, readdir } from "node:fs/promises";

interface Result { cases: { id: string; hollow: { verdict: string }; row_count: { verdict: string } }[] }
const files = (await readdir("eval/results")).filter((f) => f.startsWith("set-")).sort();
if (files.length < 2) throw new Error("Run npm run eval first.");
const read = async (f: string) => (JSON.parse(await readFile(`eval/results/${f}`, "utf8")) as Result).cases.map((c) => `${c.id}: Hollow ${c.hollow.verdict}, row counts ${c.row_count.verdict}`);
const [published, now] = [await read(files[0]!), await read(files.at(-1)!)];
const different = published.filter((line, i) => line !== now[i]);
if (different.length > 0 || published.length !== now.length) {
  console.error(`Different from ${files[0]}:\n${different.join("\n")}`);
  process.exitCode = 1;
} else console.log(`All ${now.length} backups got the published verdicts.`);
