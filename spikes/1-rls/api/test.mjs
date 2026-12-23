import { createHash } from "node:crypto";
import pg from "pg";
const pool = new pg.Pool({ host: "db", user: "duebird_api", password: "api-spike-pw", database: "duebird", max: 1 });
const orgs = async (c) => (await c.query("SELECT DISTINCT org_id FROM invoices ORDER BY 1")).rows.map((r) => r.org_id);
const attempt = async (f) => { try { return JSON.stringify(await f()); } catch (e) { return `ERROR: ${e.message}`; } };

async function asOrg(setSql, org, fn) {
  const c = await pool.connect();
  try { await c.query("BEGIN"); await c.query(setSql, [String(org)]); const r = await fn(c); await c.query("COMMIT"); return r; }
  finally { c.release(); }
}
const LOCAL = "SELECT set_config('app.current_org', $1, true)";   // same as SET LOCAL, but takes a parameter
const SESSION = "SELECT set_config('app.current_org', $1, false)"; // same as plain SET
const next = async () => { const c = await pool.connect(); try { return await orgs(c); } finally { c.release(); } };

console.log("4  no organization ever set, fresh connection:", await attempt(next));
await asOrg(LOCAL, 7, orgs);
console.log("3  after a SET LOCAL request for org 7, the next request with none set sees:", await attempt(next));
console.log("2  API query without a filter, org 7:", JSON.stringify(await asOrg(LOCAL, 7, orgs)));
await asOrg(SESSION, 7, orgs);
console.log("C3 CONTROL plain SET, the next request with none set sees:", await attempt(next));
await pool.query("RESET app.current_org");
console.log("3  after RESET on release:", await attempt(next));

const h = createHash("sha256").update("token-42").digest();
console.log("5  lookup function:", JSON.stringify((await pool.query("SELECT * FROM public.resolve_pay_token($1)", [h])).rows));
console.log("5  direct read, no organization:", await attempt(async () => (await pool.query("SELECT * FROM pay_tokens")).rows.length));
const t = []; for (let i = 0; i < 300; i++) { const s = performance.now(); await asOrg(LOCAL, 1 + (i % 50), (c) => c.query("SELECT count(*) FROM invoices WHERE status='sent'")); t.push(performance.now() - s); }
t.sort((a, b) => a - b); console.log(`   API transaction with the organization set, median ${t[150].toFixed(1)} ms, 95th percentile ${t[285].toFixed(1)} ms`);
await pool.end();
