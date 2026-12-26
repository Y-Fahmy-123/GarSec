// PostgreSQL for tests: PGlite, which is the real engine compiled to
// WebAssembly, so roles, policies and SECURITY DEFINER behave as in production.
// It has one connection, so clients take turns, which also means every test
// reuses a "pooled" connection.
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { createDatabase } from "../../src/db/database.js";
import { migrate } from "../../src/db/migrate.js";

function createTestPool(db) {
  let turn = Promise.resolve();
  return {
    async connect() {
      const previous = turn;
      let done;
      turn = new Promise((resolve) => { done = resolve; });
      await previous;
      return {
        query: async (text, values) => (values ? db.query(text, values) : (await db.exec(text)).at(-1)),
        release: () => done(),
      };
    },
  };
}

// The deployed role definitions themselves, with psql's variables filled in, so
// a change to them is tested here too.
async function rolesSql() {
  const sql = await readFile(new URL("../../../../../deploy/duebird-data/files/10-duebird-roles.sql", import.meta.url), "utf8");
  return sql.replace(/^\\getenv.*$/gm, "").replaceAll(/:'\w+'/g, "'test'").replaceAll(":DBNAME", "postgres");
}

export async function startDatabase() {
  const db = await PGlite.create();
  await db.exec(await rolesSql());
  const pool = createTestPool(db);

  await db.exec("SET ROLE duebird_migrator");
  const client = await pool.connect();
  await migrate(client);
  client.release();
  await db.exec("SET ROLE duebird_api");

  return {
    database: createDatabase(pool),
    pool,
    // Looks at the stored rows as a superuser, past row-level security.
    async inspect(text, values) {
      await db.exec("RESET ROLE");
      try {
        return (await db.query(text, values)).rows;
      } finally {
        await db.exec("SET ROLE duebird_api");
      }
    },
    close: () => db.close(),
  };
}
