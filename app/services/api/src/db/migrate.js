// Applies the SQL files in ./migrations in name order, each one once, all in one
// transaction. Run as duebird_migrator: `node src/db/migrate.js`.
import { readdir, readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { loadMigrationConfig } from "../config.js";
import { describeError, log } from "../log.js";
import { createPool } from "./pool.js";

const DIRECTORY = new URL("./migrations/", import.meta.url);
const LOCK_ID = 7_301_001; // any constant: makes parallel pods take turns

export async function migrate(client) {
  const files = (await readdir(DIRECTORY)).filter((name) => name.endsWith(".sql")).sort();
  const applied = [];
  await client.query("BEGIN");
  try {
    await client.query("SELECT pg_advisory_xact_lock($1)", [LOCK_ID]);
    await client.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
    const { rows } = await client.query("SELECT name FROM schema_migrations");
    const done = new Set(rows.map((row) => row.name));
    for (const name of files.filter((file) => !done.has(file))) {
      await client.query(await readFile(new URL(name, DIRECTORY), "utf8"));
      await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [name]);
      applied.push(name);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
  return applied;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const pool = createPool(loadMigrationConfig().databaseUrl);
  try {
    const client = await pool.connect();
    try {
      log("db.migrated", { applied: await migrate(client) });
    } finally {
      client.release();
    }
  } catch (error) {
    log("db.migration_failed", describeError(error));
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
