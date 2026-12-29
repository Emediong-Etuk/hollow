import { readFile, writeFile } from "node:fs/promises";
import { countRows, quoteIdent, withClient, type Scratch } from "../pg/scratch.ts";
import { pgDump, sha256File } from "../pg/tools.ts";
import { SHOP_TABLES, generateShop, type ShopData, type ShopProfile } from "./generate.ts";

const schemaFile = new URL("./schema.sql", import.meta.url);

/** What is known about a dump file without opening it. Stored next to it as <file>.meta.json. */
export interface DumpMeta {
  database: string;
  backup_time: string;
  sha256: string;
  row_counts: Record<string, number>;
  source: string;
}

export async function loadShop(database: string, data: ShopData): Promise<void> {
  const schema = await readFile(schemaFile, "utf8");
  await withClient(database, "hollow_restore", async (c) => {
    await c.query("BEGIN");
    await c.query(schema);
    for (const t of SHOP_TABLES) {
      await c.query(`INSERT INTO ${quoteIdent(t)} SELECT * FROM json_populate_recordset(NULL::${quoteIdent(t)}, $1)`, [JSON.stringify(data[t])]);
      await c.query(`SELECT setval(pg_get_serial_sequence($1, 'id'), greatest((SELECT max(id) FROM ${quoteIdent(t)}), 1))`, [t]);
    }
    await c.query("COMMIT");
  });
}

export async function dumpWithMeta(database: string, file: string, backupTime: Date, source: string, extraArgs: string[] = []): Promise<DumpMeta> {
  const row_counts = await withClient(database, "hollow_restore", (c) => countRows(c, SHOP_TABLES));
  await pgDump(database, file, extraArgs);
  const meta: DumpMeta = { database: "shop", backup_time: backupTime.toISOString(), sha256: await sha256File(file), row_counts, source };
  await writeFile(`${file}.meta.json`, JSON.stringify(meta, null, 2) + "\n");
  return meta;
}

/** Builds the shop in a scratch database, optionally changes it, and dumps it. */
export async function makeShopDump(
  scratch: Scratch,
  o: { seed: number; asOf: Date; file: string; profile?: ShopProfile; mutate?: (database: string) => Promise<void>; dumpArgs?: string[]; source?: string },
): Promise<DumpMeta> {
  const db = await scratch.create();
  try {
    await loadShop(db, generateShop(o.seed, o.asOf, o.profile));
    await o.mutate?.(db);
    return await dumpWithMeta(db, o.file, o.asOf, o.source ?? `sample shop, seed ${o.seed}`, o.dumpArgs);
  } finally {
    await scratch.drop(db);
  }
}
