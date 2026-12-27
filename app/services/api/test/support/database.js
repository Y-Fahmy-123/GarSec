// PostgreSQL for tests: PGlite, which is the real engine compiled to
// WebAssembly, so roles, policies and SECURITY DEFINER behave as in production.
// It has one connection, so clients take turns, which also means every test
// reuses a "pooled" connection.
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { createDatabase } from "../../src/db/database.js";
import { migrate } from "../../src/db/migrate.js";
import { createPaymentEvents } from "../../src/db/payment-events.js";

function takeTurns() {
  let turn = Promise.resolve();
  return async () => {
    const previous = turn;
    let done;
    turn = new Promise((resolve) => { done = resolve; });
    await previous;
    return done;
  };
}

function createTestPool(db, role, nextTurn) {
  return {
    async connect() {
      const done = await nextTurn();
      await db.exec(`SET ROLE ${role}`);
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
  const files = ["10-duebird-roles.sql", "11-duebird-service-roles.sql", "12-duebird-reader-role.sql"].map((name) =>
    readFile(new URL(`../../../../../deploy/duebird-data/files/${name}`, import.meta.url), "utf8"));
  return (await Promise.all(files)).join("\n").replace(/^\\getenv.*$/gm, "").replaceAll(/:'\w+'/g, "'test'").replaceAll(":DBNAME", "postgres");
}

export async function startDatabase() {
  const db = await PGlite.create();
  await db.exec(await rolesSql());
  const nextTurn = takeTurns();
  const poolFor = (role) => createTestPool(db, role, nextTurn);

  const client = await poolFor("duebird_migrator").connect();
  await migrate(client);
  client.release();
  const pool = poolFor("duebird_api");

  return {
    database: createDatabase(pool),
    paymentEvents: createPaymentEvents(poolFor("duebird_payments")),
    pool,
    poolFor,
    // Looks at the stored rows as a superuser, past row-level security.
    async inspect(text, values) {
      const done = await nextTurn();
      try {
        await db.exec("RESET ROLE");
        return (await db.query(text, values)).rows;
      } finally {
        done();
      }
    },
    close: () => db.close(),
  };
}
