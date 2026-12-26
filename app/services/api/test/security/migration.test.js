// Owners from before memberships keep their organization and their role.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const file = (name) => readFile(new URL(`../../src/db/migrations/${name}`, import.meta.url), "utf8");

test("existing owners are moved into memberships", async () => {
  const db = await PGlite.create();
  try {
    await db.exec("CREATE ROLE duebird_api");
    await db.exec(await file("001_organizations_and_users.sql"));
    await db.exec(`
      INSERT INTO organizations (name) VALUES ('Nile'), ('Delta');
      INSERT INTO users (organization_id, keycloak_subject, email, display_name, role, created_at)
        VALUES (1, 's1', 'owner@nile.test', 'N', 'owner', '2026-01-01'), (2, 's2', 'owner@delta.test', 'D', 'owner', '2026-01-02')`);
    await db.exec(await file("002_memberships_invites_sso.sql"));
    const found = [];
    for (const subject of ["s1", "s2"]) found.push(...(await db.query("SELECT * FROM resolve_caller($1)", [subject])).rows);
    assert.deepEqual(found.map(({ email, organization_name, role }) => [email, organization_name, role]),
      [["owner@nile.test", "Nile", "owner"], ["owner@delta.test", "Delta", "owner"]]);
    const { rows: members } = await db.query("SELECT status, created_at FROM memberships ORDER BY id");
    assert.deepEqual(members.map(({ status, created_at: at }) => [status, at.getUTCFullYear()]), [["active", 2026], ["active", 2026]]);
  } finally {
    await db.close();
  }
});
