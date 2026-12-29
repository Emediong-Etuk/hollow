import { globSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("nothing the agents use refers to the evaluation", () => {
  const files = globSync("src/**/*.{ts,md,sql}");
  expect(files.length).toBeGreaterThan(20);
  expect(files.filter((f) => /eval\//.test(readFileSync(f, "utf8")))).toEqual([]);
});
it("the evaluation has the promised mix", async () => {
  const { CASES } = await import("../eval/cases.ts");
  expect([CASES.length, CASES.filter((c) => c.damaged).length, CASES.filter((c) => c.in_saboteur_list === false).length]).toEqual([30, 20, 10]);
  expect(new Set(CASES.map((c) => c.seed)).size).toBe(30);
});
