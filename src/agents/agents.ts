import { readFileSync } from "node:fs";
import { z } from "zod";
import type { Message, ModelClient } from "../llm/client.ts";
import type { Profile } from "../engine/profile.ts";
import { repairSchema, type AskRestorer } from "../engine/restore.ts";
import { sabotageSchema, type Sabotage } from "../engine/sabotage.ts";
import type { Rule } from "../engine/rules.ts";

const prompt = (name: string) => readFileSync(new URL(`./prompts/${name}.md`, import.meta.url), "utf8");
const SYSTEM = { inspector: prompt("inspector"), saboteur: prompt("saboteur"), restorer: prompt("restorer") };

/** Wraps untrusted content. Escaping "<" means the content cannot close the tag early. */
const data = (label: string, v: unknown) =>
  `<data name="${label}">\n${(typeof v === "string" ? v : JSON.stringify(v)).replaceAll("<", "\\u003c")}\n</data>`;

export const ruleSchema: z.ZodType<Rule> = z.object({
  // The ID is only a label, so tidy it here and do not spend another model call on its spelling.
  id: z.string().min(1).transform((s) => `r_${s}`.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^r_(?=[a-z])/, "").slice(0, 60)),
  title: z.string().min(3).max(140),
  plain_english: z.string().min(3).max(400),
  tables: z.array(z.string().max(63)).min(1).max(8),
  sql: z.string().min(10).max(6000),
  severity: z.enum(["low", "medium", "high"]),
  reasoning: z.string().max(600),
});
const inspectorAnswer = z.object({ rules: z.array(ruleSchema).min(1).transform((r) => r.slice(0, 14)) });
const saboteurAnswer = z.object({ sabotages: z.array(sabotageSchema).min(1).transform((s) => s.slice(0, 16)) });

const messages = (system: string, user: string): Message[] => [{ role: "system", content: system }, { role: "user", content: user }];

export interface InspectorFeedback {
  /** Damage nothing caught. */
  survivors: { damage: string; why: string; rows_changed: number }[];
  /** Rules that could not be used, and the reason. */
  rejected: { title: string; sql: string; reason: string; flagged_rows?: Record<string, string> }[];
  accepted: { title: string; sql: string }[];
}

export async function askInspector(client: ModelClient, profile: Profile, focus: string, wanted: number, feedback?: InspectorFeedback): Promise<Rule[]> {
  const parts = [data("profile", profile), `Focus: ${focus}`];
  if (feedback) {
    parts.push(`These checks are already in use. Do not repeat them, even reworded.\n${data("accepted_rules", feedback.accepted)}`);
    if (feedback.rejected.length) {
      parts.push(`These were thrown away. "flagged_rows" summarises the HEALTHY rows they wrongly flagged: use it to see the exception you missed, and send a corrected version.\n${data("rejected_rules", feedback.rejected)}`);
    }
    if (feedback.survivors.length) parts.push(`This damage was NOT caught by any check. For each, work out what became inconsistent, and write a check that would catch it.\n${data("survivors", feedback.survivors)}`);
  }
  parts.push(`Return up to ${wanted} checks.`);
  return (await client.ask("inspector", messages(SYSTEM.inspector, parts.join("\n\n")), inspectorAnswer)).rules;
}

export async function askSaboteur(client: ModelClient, profile: Profile, rules: Rule[], tried: string[], wanted: number): Promise<Sabotage[]> {
  const user = [
    data("profile", profile),
    data("checks", rules.map((r) => ({ title: r.title, sql: r.sql }))),
    `Already tried, so do not repeat:\n${data("tried", tried)}`,
    `Return ${wanted} sabotages.`,
  ].join("\n\n");
  return (await client.ask("saboteur", messages(SYSTEM.saboteur, user), saboteurAnswer)).sabotages;
}

export const makeRestorer = (client: ModelClient): AskRestorer => (error, tried) =>
  client.ask("restorer", messages(SYSTEM.restorer, `${data("error", error)}\n\nAlready tried:\n${data("tried", tried)}`), repairSchema);
