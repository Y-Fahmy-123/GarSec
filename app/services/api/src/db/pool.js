import pg from "pg";
import { describeError, log } from "../log.js";

export function createPool(connectionString) {
  const pool = new pg.Pool({
    connectionString,
    max: 10,
    connectionTimeoutMillis: 3_000,
    statement_timeout: 5_000, // SC-X.17
  });
  // An idle connection that drops must not take the process down.
  pool.on("error", (error) => log("db.idle_connection_error", describeError(error)));
  return pool;
}
