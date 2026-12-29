import { z } from "zod";
import { InfraError, ModelUnavailableError, errorMessage } from "../errors.ts";
import { quoteIdent, withClient, type Scratch } from "../pg/scratch.ts";
import { pgRestore, type ToolResult } from "../pg/tools.ts";

/** Trusted extensions that ship with Postgres. A non-superuser who owns the database can create them. */
export const APPROVED_EXTENSIONS = ["pgcrypto", "citext", "pg_trgm", "uuid-ossp", "hstore", "btree_gin", "btree_gist", "unaccent", "fuzzystrmatch", "tablefunc"] as const;
const identifier = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,62}$/);

export const repairSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create_extension"), name: z.enum(APPROVED_EXTENSIONS) }),
  z.object({ action: z.literal("create_role"), name: identifier.refine((n) => !/^(pg_|hollow_|postgres$)/i.test(n), "That role name is reserved.") }),
  z.object({ action: z.literal("create_schema"), name: identifier.refine((n) => !/^pg_/i.test(n), "That schema name is reserved.") }),
  z.object({ action: z.literal("retry_restore") }),
  z.object({ action: z.literal("give_up"), reason: z.string().max(400).default("") }),
]);
export type Repair = z.infer<typeof repairSchema>;

export type Diagnosis =
  | { kind: "repair"; repair: Repair }
  /** The backup itself is bad. No repair on our side would help a real recovery either. */
  | { kind: "contents"; reason: string }
  /** Our scratch server is the problem, so this says nothing about the backup. */
  | { kind: "ours"; reason: string }
  | { kind: "unknown" };

const EXTENSION_FOR: [RegExp, (typeof APPROVED_EXTENSIONS)[number]][] = [
  [/type "(?:\w+\.)?citext" does not exist/, "citext"],
  [/type "(?:\w+\.)?hstore" does not exist/, "hstore"],
  [/function (?:\w+\.)?uuid_generate_v\w+\(.*does not exist/, "uuid-ossp"],
  [/function (?:\w+\.)?(?:crypt|gen_salt|digest|hmac|pgp_\w+)\(.*does not exist/, "pgcrypto"],
  [/operator class "(?:\w+\.)?g(?:in|ist)_trgm_ops" does not exist/, "pg_trgm"],
  [/function (?:\w+\.)?unaccent\(.*does not exist/, "unaccent"],
];

/** Matches the errors we already understand. Only an error that falls through to "unknown" reaches a model. */
export function diagnose(stderr: string): Diagnosis {
  if (/No space left on device|could not extend file|out of memory|out of shared memory|Cannot allocate memory/i.test(stderr)) {
    return { kind: "ours", reason: "The scratch server ran out of disk or memory." };
  }
  if (/connection to server .* failed|server closed the connection|terminating connection|the database system is/i.test(stderr)) {
    return { kind: "ours", reason: "The scratch server went away during the restore." };
  }
  if (/extension "[^"]+" is not available|could not open extension control file/i.test(stderr)) {
    return { kind: "ours", reason: `Our scratch server does not have an extension this backup needs: ${firstError(stderr)}` };
  }
  if (/unsupported version \(.*\) in file header/i.test(stderr)) {
    return { kind: "ours", reason: "The backup was made by a newer Postgres than our scratch server." };
  }
  if (/unexpected end of file|end of file|could not (?:read|uncompress|find block|seek)|corrupt|invalid (?:compressed|block)|did not find magic string|not appear to be a valid archive|input file is too short|inflate|decompress/i.test(stderr)) {
    return { kind: "contents", reason: `The backup file is damaged or cut short: ${firstError(stderr)}` };
  }
  if (/violates foreign key constraint|could not create unique index|violates (?:check|not-null|unique) constraint|is violated by some row|invalid input syntax|invalid byte sequence/i.test(stderr)) {
    return { kind: "contents", reason: `The data in the backup breaks its own database rules: ${firstError(stderr)}` };
  }
  const role = /role "([^"]+)" does not exist/.exec(stderr);
  if (role) return asRepair({ action: "create_role", name: role[1] });
  const schema = /schema "([^"]+)" does not exist/.exec(stderr);
  if (schema) return asRepair({ action: "create_schema", name: schema[1] });
  for (const [re, name] of EXTENSION_FOR) if (re.test(stderr)) return asRepair({ action: "create_extension", name });
  return { kind: "unknown" };
}

function asRepair(r: unknown): Diagnosis {
  const parsed = repairSchema.safeParse(r);
  return parsed.success ? { kind: "repair", repair: parsed.data } : { kind: "unknown" };
}

export function firstError(stderr: string): string {
  const line = stderr.split("\n").find((l) => /error:/i.test(l)) ?? stderr.split("\n")[0] ?? "";
  return line.replace(/^pg_restore: (?:error: )?/, "").trim().slice(0, 300);
}

export interface AppliedRepair { error: string; repair: Repair; chosen_by: "code" | "restorer" }
export interface RestoreOutcome {
  status: "ok" | "failed_by_contents" | "failed_on_our_side";
  database?: string;
  attempts: number;
  repairs: AppliedRepair[];
  reason?: string;
  /** Roles exist outside any one database, so the drill has to remove them afterwards. */
  createdRoles: string[];
}
export type AskRestorer = (error: string, tried: AppliedRepair[]) => Promise<Repair>;

const MAX_REPAIRS = 3;

/** Restores into a new scratch database, repairing at most three times. Each attempt starts clean. */
export async function restoreWithRepairs(scratch: Scratch, file: string, askRestorer?: AskRestorer, restore: typeof pgRestore = pgRestore): Promise<RestoreOutcome> {
  const repairs: AppliedRepair[] = [];
  const createdRoles: string[] = [];
  for (let attempt = 1; ; attempt++) {
    const database = await scratch.create();
    const done = (status: RestoreOutcome["status"], reason?: string): RestoreOutcome => ({
      status, attempts: attempt, repairs, createdRoles, ...(status === "ok" ? { database } : {}), ...(reason ? { reason } : {}),
    });
    for (const r of repairs) await applyRepair(database, r.repair, createdRoles);
    const res: ToolResult = await restore(database, file);
    if (res.code === 0) return done("ok");
    await scratch.drop(database);
    if (res.timedOut) return done("failed_on_our_side", "The restore ran out of time.");
    if (res.signal) return done("failed_on_our_side", `The restore was stopped by the system (${res.signal}), which usually means it ran out of memory.`);

    const error = firstError(res.stderr);
    const d = diagnose(res.stderr);
    if (d.kind === "contents") return done("failed_by_contents", d.reason);
    if (d.kind === "ours") return done("failed_on_our_side", d.reason);
    if (repairs.length >= MAX_REPAIRS) return done("failed_by_contents", `Still failing after ${MAX_REPAIRS} repairs: ${error}`);

    let next: AppliedRepair;
    if (d.kind === "repair" && !tried(repairs, error, d.repair)) {
      next = { error, repair: d.repair, chosen_by: "code" };
    } else {
      if (!askRestorer) return done("failed_on_our_side", `The restore failed with an error we do not recognise, and the Restorer is not available: ${error}`);
      try {
        next = { error, repair: await askRestorer(res.stderr.slice(0, 4000), repairs), chosen_by: "restorer" };
      } catch (e) {
        if (e instanceof ModelUnavailableError) return done("failed_on_our_side", `The restore failed with an error we do not recognise, and no model answered: ${error}`);
        throw e;
      }
      if (next.repair.action !== "give_up" && tried(repairs, error, next.repair)) {
        return done("failed_by_contents", `No new repair to try for this error: ${error}`);
      }
    }
    repairs.push(next);
    if (next.repair.action === "give_up") return done("failed_by_contents", `No repair is known for this error: ${error}`);
  }
}

const tried = (repairs: AppliedRepair[], error: string, r: Repair) =>
  repairs.some((x) => x.error === error && JSON.stringify(x.repair) === JSON.stringify(r));

async function applyRepair(database: string, r: Repair, createdRoles: string[]): Promise<void> {
  try {
    switch (r.action) {
      case "create_extension":
        await withClient(database, "hollow_restore", (c) => c.query(`CREATE EXTENSION IF NOT EXISTS ${quoteIdent(r.name)}`));
        return;
      case "create_schema":
        await withClient(database, "hollow_restore", (c) => c.query(`CREATE SCHEMA IF NOT EXISTS ${quoteIdent(r.name)}`));
        return;
      case "create_role":
        if (createdRoles.includes(r.name)) return;
        await withClient("postgres", "postgres", (c) => c.query(`CREATE ROLE ${quoteIdent(r.name)} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`)).catch((e: unknown) => {
          if ((e as { code?: string }).code !== "42710") throw e; // Already there, left by an earlier crash.
        });
        createdRoles.push(r.name);
        return;
      case "retry_restore":
      case "give_up":
        return;
    }
  } catch (e) {
    throw new InfraError(`Could not carry out the repair ${r.action}: ${errorMessage(e)}`);
  }
}

/** Call after the scratch databases are gone, because policies inside them may still refer to the roles. */
export async function dropRoles(names: string[]): Promise<void> {
  if (names.length === 0) return;
  await withClient("postgres", "postgres", async (c) => {
    for (const n of names) await c.query(`DROP ROLE IF EXISTS ${quoteIdent(n)}`);
  });
}
