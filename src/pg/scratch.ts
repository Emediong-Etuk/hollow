import { randomBytes } from "node:crypto";
import pg from "pg";
import { config } from "../config.ts";
import { InfraError, errorMessage } from "../errors.ts";

/**
 * Three roles, from most to least powerful:
 *  postgres        creates and drops scratch databases. Never runs anything inside a restored one.
 *  hollow_restore  owns restored databases. Not a superuser, cannot create roles or databases.
 *  hollow_check    can only SELECT. Every AI-written rule runs as this role.
 */
export type Role = "postgres" | "hollow_restore" | "hollow_check";

export const quoteIdent = (s: string): string => `"${s.replaceAll('"', '""')}"`;

// bigint and numeric arrive as strings. Counts are small here, so parse int8 to number.
pg.types.setTypeParser(20, (v) => Number(v));

export async function connect(database: string, role: Role): Promise<pg.Client> {
  const client = new pg.Client({
    host: "127.0.0.1",
    port: config.scratchPort,
    user: role,
    database,
    connectionTimeoutMillis: 10_000,
  });
  // A dropped connection surfaces on the next query. Without a listener it would crash the process.
  client.on("error", () => {});
  try {
    await client.connect();
  } catch (e) {
    throw new InfraError(`Scratch Postgres is not reachable: ${errorMessage(e)}`);
  }
  return client;
}

export async function withClient<T>(database: string, role: Role, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const client = await connect(database, role);
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => {});
  }
}

export async function ensureRoles(): Promise<void> {
  await withClient("postgres", "postgres", async (c) => {
    await c.query(`
      SELECT pg_advisory_lock(4242);
      DO $$ BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'hollow_restore') THEN
          CREATE ROLE hollow_restore LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
        END IF;
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'hollow_check') THEN
          CREATE ROLE hollow_check LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
          -- Without this, a table with row-level security would look empty and every rule on it would pass.
          ALTER ROLE hollow_check BYPASSRLS;
          ALTER ROLE hollow_check SET default_transaction_read_only = on;
          ALTER ROLE hollow_check SET temp_file_limit = '64MB';
          ALTER ROLE hollow_check SET search_path = public;
        END IF;
      END $$;
      SELECT pg_advisory_unlock(4242);`);
  });
}

/** Tracks the scratch databases of one run, so all of them can be dropped even after a failure. */
export class Scratch {
  readonly prefix = `${config.scratchPrefix}_${randomBytes(5).toString("hex")}`;
  #n = 0;
  #open = new Set<string>();

  async create(template?: string): Promise<string> {
    const name = `${this.prefix}_${++this.#n}`;
    await withClient("postgres", "postgres", async (c) => {
      const from = template ? ` TEMPLATE ${quoteIdent(template)}` : " TEMPLATE template0";
      await c.query(`CREATE DATABASE ${quoteIdent(name)} OWNER hollow_restore${from} STRATEGY file_copy`);
    });
    this.#open.add(name);
    return name;
  }

  async drop(name: string): Promise<void> {
    await withClient("postgres", "postgres", (c) => c.query(`DROP DATABASE IF EXISTS ${quoteIdent(name)} WITH (FORCE)`));
    this.#open.delete(name);
  }

  async dropAll(): Promise<void> {
    for (const name of [...this.#open]) await this.drop(name);
  }
}

/** Removes databases a crashed process left behind. Call only at start-up, when no run is active. */
export async function dropLeftovers(): Promise<number> {
  return withClient("postgres", "postgres", async (c) => {
    const { rows } = await c.query<{ datname: string }>("SELECT datname FROM pg_database WHERE starts_with(datname, $1)", [`${config.scratchPrefix}_`]);
    for (const r of rows) await c.query(`DROP DATABASE IF EXISTS ${quoteIdent(r.datname)} WITH (FORCE)`);
    return rows.length;
  });
}

/** Lets hollow_check read the restored tables and sequences. Run by the owner, not by the superuser. */
export async function grantReadOnly(database: string, schemas: string[] = ["public"]): Promise<void> {
  await withClient(database, "hollow_restore", async (c) => {
    for (const s of schemas.map(quoteIdent)) {
      await c.query(`GRANT USAGE ON SCHEMA ${s} TO hollow_check`).catch(() => {}); // template0's public already grants USAGE
      await c.query(`GRANT SELECT ON ALL TABLES IN SCHEMA ${s} TO hollow_check`);
      await c.query(`GRANT SELECT ON ALL SEQUENCES IN SCHEMA ${s} TO hollow_check`);
    }
    await c.query("ANALYZE");
  });
}

export async function countRows(c: pg.Client, tables: readonly string[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of tables) out[t] = (await c.query<{ n: number }>(`SELECT count(*) AS n FROM ${quoteIdent(t)}`)).rows[0]!.n;
  return out;
}
