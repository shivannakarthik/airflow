// Server-only. One query function for the whole app: Postgres when the host provides DATABASE_URL,
// in-memory PGlite (migrated from ./migrations) when it does not, which is local development only.
import { readdir, readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";

const databaseUrl = process.env.DATABASE_URL?.trim() ?? "";

// Kept on globalThis so that hot reloads in development do not open a second pool or a second
// empty in-memory database.
const shared = (globalThis.__designSiteDb ??= { pool: undefined, local: undefined });

async function startLocal() {
  const db = new PGlite();
  const files = (await readdir("migrations").catch(() => [])).filter((name) => name.endsWith(".sql")).sort();
  for (const file of files) {
    await db.exec(await readFile(`migrations/${file}`, "utf8"));
  }
  return db;
}

/** Run one parameterised statement and return its rows. Values always go in `params`, never in `text`. */
export async function sql(text, params = []) {
  if (databaseUrl !== "") {
    shared.pool ??= new pg.Pool({ connectionString: databaseUrl, max: 5 });
    return (await shared.pool.query(text, params)).rows;
  }
  shared.local ??= startLocal().catch((error) => {
    shared.local = undefined;
    throw error;
  });
  return (await (await shared.local).query(text, params)).rows;
}
