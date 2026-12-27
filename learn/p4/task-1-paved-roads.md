# Task 1 — Paved roads and secure coding

## Your role

You can't review every line. So you and the tech lead build a few shared components that are safe by default, and the rule is: use them. These are **paved roads**. Your job is to know what each one prevents, and to notice when code drives around it.

## Why now

A shared component is cheap while there are ten callers. Once fifty handlers each make their own database calls, you're reviewing fifty versions of the same check.

## Read first

- [`app/CLAUDE.md`](../../app/CLAUDE.md): the six rules.
- **Database:** [`database.js`](../../app/services/api/src/db/database.js), the top of [`repositories.js`](../../app/services/api/src/db/repositories.js), and the policy in [migration 003](../../app/services/api/src/db/migrations/003_customers.sql).
- **Database roles:** [`10-duebird-roles.sql`](../../deploy/duebird-data/files/10-duebird-roles.sql).
- **Authorization:** [`middleware.js`](../../app/services/api/src/auth/middleware.js) and [`policy.js`](../../app/services/api/src/auth/policy.js).
- **Outbound HTTP:** [`safe-client.js`](../../app/services/api/src/http/safe-client.js) and [`addresses.js`](../../app/services/api/src/http/addresses.js).

## Do it

1. **Explain each road** in `my-work/p4-1-paved-roads.md`: the attack it stops, the lines that stop it, and what it can't stop.
2. **Drive around each one.** On a throwaway branch, add a file under `src/customers/` with a raw `fetch`, a raw `pool.query` and an inline `role === "owner"`. Predict what will notice. Then run `npm test` and the [paved-road rules](../../security/semgrep/README.md#run-them). Delete the file.
3. **Build something small on the roads:** `GET /v1/orgs/{orgId}/customer-count`, which answers `{"count": 12}`. Every role may call it. Start with the repository method, then the route, copying how `listCustomers` is mounted in [`app.js`](../../app/services/api/src/app.js).
4. Run `npm test` after each step. Let the failures tell you what a new route owes the project, and write that list down.
5. **Remove `organization_id` from your query** and ask for the count as two organizations. Explain the result, then put it back.
6. **Check your own diff** against the six rules, one line for each.

## Tips

- **Two layers can hide each other's bugs.** If one fails and the other still protects you, nothing looks wrong. Test each with the other out of the way.
- Some tests hold a list or a number of routes. Updating those is right. Changing what a test *expects of a caller* isn't.
- Look at who owns the tables, and who the API connects as. Row-level security depends on it.
- For the HTTP client, ask *when* the address is checked, not only *whether*.
- A scanner rule finds a wrong turn. It can't see a road that nobody took, such as a route with no authorization at all.

## Stuck? Learn it here

- [API1:2023 Broken Object Level Authorization](https://api-security.owasp.org/editions/2023/en/0xa1-broken-object-level-authorization/), OWASP API Top 10: why "get by ID" is never enough.
- [Row security policies](https://www.postgresql.org/docs/18/ddl-rowsecurity.html), PostgreSQL: who the policies apply to, and who they skip.
- [Server-Side Request Forgery Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html), OWASP: what the safe client is for.
- [Authorization Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html), OWASP: "deny by default", and checking on every request.

## Done when

- [ ] For each road you can name one attack it stops and one it doesn't.
- [ ] You saw each detour get caught, and you know by what.
- [ ] Your endpoint works, `npm test` is green, and no test got weaker.
- [ ] You can say why step 5 gave the numbers it did.

## Ask for a review

Use the prompt in [working with an AI reviewer](../ai-reviewer.md) with this task part:

```text
The guide is learn/p4/task-1-paved-roads.md. My notes are my-work/p4-1-paved-roads.md and
my change is the diff of this branch against training.
Check especially:
- Which claim about a paved road can't I point to a line for?
- Does my endpoint take the organization from anywhere except req.membership?
- Which part of my change is untested? Ask me, don't write the test.
Don't rewrite my code.
```

## Model answer

For the roads: [ADR-002](../../docs/adr/ADR-002-multi-tenancy.md), [ADR-003](../../docs/adr/ADR-003-authorization.md) and [ADR-009](../../docs/adr/ADR-009-outbound-http.md). For your endpoint, compare with `listCustomers`: its route, its line in `policy.js`, its row in the [authorization matrix](../../security/test-plan/authorization-matrix.csv), and its entry in the [API contract](../../api/openapi.yaml).
