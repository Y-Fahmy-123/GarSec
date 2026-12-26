# Test cases

> **Model answer.** Doing the exercises? Write your own first: [test plan guide](../../learn/p2/task-9-security-test-plan.md).

One test for each security criterion, named after it: `TC-RFD-1.1` checks `SC-RFD-1.1`. `DT` tests check design decisions that have no story. The same list, with threat IDs, is in [`test-cases.csv`](test-cases.csv).

**"Prove it"** is a change that must make the test fail. Make it once when the test is written. A test that has never failed proves nothing.

## Every request and job

| Test | Severity | Level | Do this | Passes when | Prove it |
|---|---|---|---|---|---|
| TC-X.1 | High | Integration | Run the authorization matrix: every operation in the contract against every kind of caller | Every cell matches `authorization-matrix.csv` | Remove the role check from one handler |
| TC-X.2 | High | Integration | Stop OPA; then make it slow (300 ms); then make it return rubbish. Send an allowed request each time | 503 every time, an alert is raised, and nothing was changed | Turn the error branch into "allow" |
| TC-X.3 | High | Integration | As each database role, set organization A and run queries with no filter on every table that has `org_id` | Only A's rows. No organization set gives an error. A table without a policy fails the build | Give the worker role `BYPASSRLS` |
| TC-X.4 | High | Integration | For every write operation, add an unknown field and each server-set field (`status`, `orgId`, `paidAt`) | 400, and the stored row is unchanged | Allow additional properties in one schema |
| TC-X.5 | High | Static rule | Static rule: no string-built SQL in Express or Python. Also send quotes and comments in every text field | The rule finds nothing; stored text comes back unchanged | Add one f-string query |
| TC-X.6 | Medium | Integration | For every operation and role, compare the response with the schema and fail on any extra field | No undeclared fields | Return a whole database row from one handler |
| TC-X.7 | Low | Integration | Cause a failure in the database, OPA and storage, and send broken JSON | Only `code`, `message` and `requestId`; no SQL, stack or hostname | Turn on Express's default error page |
| TC-X.8 | High | Integration | Call every operation that has `x-audit-event`, then make the audit insert fail | One event with every field; when the insert fails, the action is undone too | Move the audit insert outside the transaction |
| TC-X.9 | Medium | Integration | Cause failed sign-ins and refused requests, then search all logs for the passwords, tokens and codes used | Each attempt is logged. None of the secret values appears | Log the request body |
| TC-X.10 | Critical | Integration | Send the worker a pickle message, a JSON message with extra fields, and connect to Redis with no password | All refused; the pickle's command didn't run | Add pickle to `accept_content` (it must then run) |
| TC-X.11 | High | Integration | Request a private, loopback, link-local and metadata address, IPv4 written as IPv6, a redirect, a name that changes address after the check, and a server that sends one byte per second | All refused or timed out; an internal test server got no requests | Use the plain HTTP library |
| TC-X.12 | High | Static rule | Static rule: `Math.random` and Python's `random` are banned outside tests. Check that tokens decode to at least 16 bytes | The rule finds nothing; lengths are correct | Generate one token with `Math.random` |
| TC-X.13 | High | Integration | Run every job type twice with the same row; then kill the worker halfway and let it retry | One refund, one email, one SMS, one webhook event ID | Remove the idempotency key |
| TC-X.14 | High | Integration | Put jobs in the queue for a row that is already done, cancelled, from another organization, or missing | Nothing happens, and it's logged | Let the refund job read its amount from the job |
| TC-X.15 | Critical | Integration | List the routes Express really serves and compare them with the contract. Then request known paths in capitals, with `%2f`, `//`, `/./` and a trailing slash | The lists are equal; every variant gets 404 at the edge and at the API directly | Add a route that isn't in the contract |
| TC-X.16 | High | Staging | Open pay, invite, magic and file links through the edge, then search the edge and API logs for the tokens | Only the marker appears | Turn off the log filter |
| TC-X.17 | Medium | Integration | Run a 6-second query, ask for 1,000 items, and send a 2 MiB body | Cancelled at 5 seconds; refused; refused | Remove the statement timeout |
| TC-X.18 | High | Configuration | List the secrets and queues of each worker. Fail one webhook endpoint 20 times while refunds are waiting | Only the money worker has the payment key; the endpoint pauses; refunds aren't delayed | Give both workers the same settings file |

## Organizations and roles

| Test | Severity | Level | Do this | Passes when | Prove it |
|---|---|---|---|---|---|
| TC-ORG-1.1 | Low | Staging | Sign up with a known and an unknown email, 50 times each | Same status and body; median times differ by less than 100 ms | Return early for known emails |
| TC-ORG-1.2 | Medium | Integration | Sign up without verifying; use a verification token twice, and after 24 hours | No user or organization exists; the second and late uses are refused | Create the user before verification |
| TC-ORG-1.3 | Medium | Integration | Send 11 signups in a minute from one IP, then change the forwarding header | The 11th gets 429, and the header changes nothing | Read the IP from the header |
| TC-ORG-2.1 | High | Integration | Accept an invite as another user, twice, and after 7 days | All refused with the same answer | Skip the email comparison |
| TC-ORG-2.2 | Low | Integration | Send 31 invites in an hour from one organization | The 31st gets 429 | Key the limit on the user |
| TC-ORG-3.1 | High | Integration | As accountant and viewer, change your own role and someone else's | 404, no change, attempt logged | Matrix covers it |
| TC-ORG-3.2 | High | Integration | Keep a session and an API token open for a member, then remove them | Session: next request gets 401. Their API keys are revoked. Tokens stop within 5 minutes | Delete the membership only |
| TC-ORG-3.3 | High | Integration | Demote an owner who created two keys, keeping one | One still works, one is refused | Ignore `keepApiKeyIds` |
| TC-ORG-4.1 | High | Integration | Use one session in organizations A and B in turn, with different roles, and at the same time | Each answer follows that organization's role | Cache the role in the session |
| TC-ORG-5.1 | High | Integration | As the API and worker database roles, update, delete and truncate audit events | Permission denied each time | Grant `UPDATE` |
| TC-ORG-5.2 | High | Integration | Read an invoice while impersonating, and check the event | Staff member is `actor`, the user is `onBehalfOf`, the reason is there | Log the session's user as actor |
| TC-ORG-5.3 | High | Operations | Create an event, wait a minute, then try to change the copy with every application account | The copy exists and can't be changed | Stop the log shipper (an alert must fire) |

## Sign-in and sessions

| Test | Severity | Level | Do this | Passes when | Prove it |
|---|---|---|---|---|---|
| TC-AUTH-1.1 | High | Integration | Fail sign-in repeatedly; try an 11-character password and one from a breach list | Blocked; refused; refused | Turn off brute-force detection in the realm |
| TC-AUTH-1.3 | Medium | Integration | Lock an account, then wait 15 minutes (test clock) | The right password works again without an administrator | Make lockout permanent |
| TC-AUTH-1.2 | Medium | Integration | As a viewer without MFA, start an export and request a token; move the clock 15 days | Refused; refused; locked out until enrolled | Check MFA only at sign-in |
| TC-AUTH-2.1 | High | Integration | Use a link twice and after 15 minutes; look at how it's stored | Refused; refused; only a hash is stored | Store the raw token |
| TC-AUTH-2.2 | High | Integration | Use a magic link as a user with MFA, and as a member whose organization enforces SSO for their domain | MFA is still asked; the organization stays closed | Create the full session straight after the link |
| TC-AUTH-2.3 | Low | Integration | Request links for known and unknown emails | Same status and body; similar time | Return 404 for unknown emails |
| TC-AUTH-2.4 | Medium | Integration | Load the link page five times, then click | Preview shows a masked email and creates no session; the click still works | Verify the token on page load |
| TC-AUTH-3.1 | High | Integration | Copy the cookie, sign out, and reuse the copy | 401 in Duebird, and Keycloak asks for a sign-in | Only clear the browser's cookie |
| TC-AUTH-3.2 | High | Integration | Read `Set-Cookie` for the customer and staff sessions | `__Host-`, `Secure`, `HttpOnly`, `SameSite=Lax`, no `Domain` | Drop one attribute |
| TC-AUTH-3.3 | High | Integration | With a test clock: just before and just after each idle and total limit, for members and staff | Works before, 401 after | Extend the total limit on each request |
| TC-AUTH-3.4 | High | Integration | Compare the session ID before and after sign-in, MFA, and starting and ending impersonation; reuse the old one | A new ID each time; the old one is refused | Keep the ID after sign-in |
| TC-AUTH-3.5 | High | Integration | With MFA 11 minutes old: change SSO, add a domain, create a key, make someone an owner | 401 `mfa_required` each time; after fresh MFA it works, and all owners get an email | Check that MFA happened, not when |

## Enterprise SSO

| Test | Severity | Level | Do this | Passes when | Prove it |
|---|---|---|---|---|---|
| TC-SSO-1.1 | High | Integration | From a tenant's provider, claim an existing user's email, an unverified domain, and the same subject ID as another tenant's provider | No access to the existing account; refused; two separate identities | Look the user up by email |
| TC-SSO-1.2 | High | Integration | Send ID tokens that are unsigned, from another issuer, for another audience, and expired | All refused | Skip the audience check |
| TC-SSO-1.3 | High | Integration | Save a client secret, then search every response, log and audit event for it | Never appears | Return the stored settings object |
| TC-SSO-1.4 | High | Integration | **Repeat the spike 4 takeover:** from a provider's session, run the password and MFA actions, then open another organization | Keycloak refuses both actions; the other organization gets 404 | Link the identity to the direct account |
| TC-SSO-1.5 | Medium | Integration | Verify a domain that another organization holds; remove a DNS record and run the weekly check | Refused; sign-in through that domain stops | Skip the uniqueness check |
| TC-SSO-1.6 | High | Integration | With SSO enforced, sign in directly as a member in the domain and as an outside accountant | Member: that organization gets 404. Accountant: works | Apply the rule to everyone, or to no one |

## Customers

| Test | Severity | Level | Do this | Passes when | Prove it |
|---|---|---|---|---|---|
| TC-CUS-1.1 | Medium | Integration | As a viewer, create, change and delete a customer | 404, and nothing changed | Matrix covers it |
| TC-CUS-1.2 | Medium | Integration | Delete a customer, then search every table, file and export for their email, phone and address | Only the name and tax ID on issued invoices remain | Hide the row instead of clearing it |

## Invoices

| Test | Severity | Level | Do this | Passes when | Prove it |
|---|---|---|---|---|---|
| TC-INV-1.1 | High | Unit | Generate random line items, including zero, the maximum, many lines and rounding edges | Totals equal an independent calculation; anything that overflows is refused | Use floating point |
| TC-INV-1.2 | High | Integration | Send `status`, `total` and `number` when creating and changing an invoice | 400 | Covered by SC-X.4 too |
| TC-INV-2.1 | High | Integration | Open invoice B's page with invoice A's token; check token length | 404; at least 128 bits | Use the invoice ID in the link |
| TC-INV-2.2 | Medium | Integration | Name an organization `<b>PayPal</b>`, send to 21 new recipients in a day, and use the report link | Text is escaped; the 21st is refused; the report is recorded | Render the name as HTML |
| TC-INV-3.1 | High | Integration | Send a sort value outside the list, and SQL in the search text | 400; treated as plain text | Pass `sort` into the query |
| TC-INV-3.2 | Medium | Integration | Request each `expand` value and compare with the public schema | No other fields | Return the whole user record |
| TC-INV-4.1 | High | Integration | Send bulk lists that contain another organization's ID **first, in the middle and last**, plus duplicates | `not_found` for each foreign ID in every position; those invoices are unchanged | Check only one ID of the list |
| TC-INV-5.1 | High | Integration | Void an invoice with a full, a partial and a refunded payment, then with a failed and a pending one | 409 for the first three; the last two are voided | Check only the `paid` status |

## Payments

| Test | Severity | Level | Do this | Passes when | Prove it |
|---|---|---|---|---|---|
| TC-PAY-1.1 | High | Integration | Add amount and currency to the checkout request; compare the amount sent to the provider with the invoice | 400; amounts are equal | Read the amount from the request |
| TC-PAY-1.2 | High | Integration | With a pay token, call every other operation | No access, and the response holds only `PayerInvoice` fields | Accept a pay token as a session |
| TC-PAY-1.3 | Medium | Integration | Start two checkouts at once; pay both; pay while voiding | One open checkout; extra payments are held; the invoice is never both paid and void | Remove the lock |
| TC-PAY-2.1 | Critical | Integration | Send events with no signature, a wrong one, a changed body, and a correct signature that is 6 minutes old | All refused, nothing changed, and an alert is raised | Check the signature after parsing the body |
| TC-PAY-2.2 | High | Integration | Send one event twice, twice at the same moment, and with a wrong amount and currency | One payment; mismatches are held | Remove the unique constraint |
| TC-PAY-2.3 | Medium | Integration | Read the stored body as each database role | Only the payment handler and reconciliation can; the bytes equal what was sent | Store the parsed version |
| TC-PAY-3.1 | High | Integration | Add a payment only on our side, one only on theirs, and one with a different amount | Three alerts, each naming the payment | Compare totals only |
| TC-PAY-3.2 | Medium | Staging | Stop the scheduler for 27 hours (test clock) | An alert | Alert only on failure, not on silence |

## Credit notes

| Test | Severity | Level | Do this | Passes when | Prove it |
|---|---|---|---|---|---|
| TC-CRN-1.1 | High | Integration | Issue credit notes at the limit, one cent above it, and 20 at once | Never more than the invoice total | Check before the transaction |
| TC-CRN-1.2 | High | Integration | Repeat a request with the same key; with the same key and another amount | Same result once; refused | Ignore the key |
| TC-CRN-1.3 | High | Integration | **Known gap (RA-004).** Issue a full credit note on a paid invoice, then refund the payment | Today both succeed. The test records that, and **fails the build once RA-004 expires** | Set the expiry date in the past |

## Refunds

| Test | Severity | Level | Do this | Passes when | Prove it |
|---|---|---|---|---|---|
| TC-RFD-1.1 | High | Integration | Refund at the limit, one cent above it, and send 20 refunds at once that together exceed it | Never more than was captured | Remove the row lock |
| TC-RFD-1.2 | High | Integration | Refund a payment of another organization | 404, and no job is queued | Load the payment by ID only |
| TC-RFD-1.3 | High | Integration | Refund from a session without MFA, and without an idempotency key | 401 `mfa_required`; 400 | Check that the user has MFA, not that they used it |
| TC-RFD-1.4 | High | Integration | Send 6 refunds in a day with an API token | The 6th is refused; owners got 5 emails | Count per key instead of per organization |

## Attachments

| Test | Severity | Level | Do this | Passes when | Prove it |
|---|---|---|---|---|---|
| TC-ATT-1.1 | Medium | Integration | Upload HTML named `.png`, an SVG, a file that is valid as two types, and an empty file | All refused | Trust the `Content-Type` header |
| TC-ATT-1.2 | Medium | Integration | Upload with names such as `../../x`, very long ones, and ones with control characters | The storage key has no part of the name; the shown name is cleaned | Use the name in the key |
| TC-ATT-1.3 | High | Integration | Download another organization's file by record ID, by storage key, and with one character of the key changed | 404 or refused; own files come as a download with `nosniff` | Authorize by looking at the key |
| TC-ATT-1.4 | Medium | Integration | **Known gap (RA-003).** Upload the harmless EICAR test file inside a PDF | Today it's accepted. The test records that, and fails the build once RA-003 expires | Set the expiry date in the past |

## PDFs and tax

| Test | Severity | Level | Do this | Passes when | Prove it |
|---|---|---|---|---|---|
| TC-PDF-1.1 | High | Integration | Put HTML in every field that reaches the template, including each tax provider field | It appears as text in the PDF | Mark one field as safe |
| TC-PDF-1.2 | High | Integration | Make the mock tax vendor return extra fields, HTML, a wrong type, a redirect, and nothing for 30 seconds | The invoice stays a draft; nothing extra is stored | Accept any JSON |
| TC-PDF-1.3 | High | Integration | **Repeat spike 3:** send hostile HTML with a test server that logs requests | No requests; no secret in the PDF; page processes run in their own namespaces | Connect the renderer to the normal network |

## Webhooks

| Test | Severity | Level | Do this | Passes when | Prove it |
|---|---|---|---|---|---|
| TC-WHK-1.1 | High | Integration | Register an allowed address, then point its name at an internal server before the delivery and between retries | Refused on each attempt | Check only at registration |
| TC-WHK-1.2 | High | Integration | Check a delivery's signature with the endpoint's secret, with another endpoint's, and after changing the timestamp | Only the first is valid | Sign the body without the timestamp |
| TC-WHK-1.3 | High | Integration | Make an endpoint answer with a known text, then search the API, database and logs | Never appears | Store the response for debugging |

## Reminders

| Test | Severity | Level | Do this | Passes when | Prove it |
|---|---|---|---|---|---|
| TC-REM-2.1 | Medium | Integration | Send 4 extra recipients, and 3 with duplicates | 400; each person gets one message | Check only in the web app |
| TC-REM-2.2 | Medium | Integration | Send up to the daily SMS limit, changing the forwarding header each time, then 20 at once | Stops at 200 for the organization | Key the limit on the IP |

## Reports

| Test | Severity | Level | Do this | Passes when | Prove it |
|---|---|---|---|---|---|
| TC-RPT-1.1 | High | Integration | Send a column that isn't on the list when **creating** and when **updating** a report | 400 both times | Validate only on create |
| TC-RPT-1.2 | High | Integration | Write a hostile definition straight into the database, then run the nightly job | The job refuses it; no other organization's rows are read | Build the query with string formatting |
| TC-RPT-1.3 | Medium | Unit | Export names starting with `=`, `+`, `-`, `@`, tab and carriage return, also after a quote or newline | Each cell starts with a single quote | Handle `=` only |

## Public API

| Test | Severity | Level | Do this | Passes when | Prove it |
|---|---|---|---|---|---|
| TC-API-1.1 | High | Integration | Create a key, then read it back; search the database; run the secret scanner on a file with it | Shown once; only a hash stored; the scanner finds it | Return the key when listing |
| TC-API-2.1 | High | Integration | With a read-only key, ask for each write scope, for a mix, for an unknown scope, and for none | Refused; the token never holds more than the key | Copy the requested scopes into the token |
| TC-API-2.2 | High | Integration | Send tokens with `none`, HS256 signed with the public key, another audience, another key ID, and expired | All 401 | Accept the algorithm named in the token |
| TC-API-3.1 | High | Integration | Put another organization's ID in the export request; change the job; use the link after 15 minutes | Refused; only the caller's organization is exported; link expired | Take the organization from the job |

## Staff

| Test | Severity | Level | Do this | Passes when | Prove it |
|---|---|---|---|---|---|
| TC-ADM-1.1 | Critical | Integration | Call every staff route with a customer session, an SSO session, an API token and nothing, **directly at the API** and through the edge | 401 every time | Rely on the edge rule |
| TC-ADM-1.2 | Critical | Staging | Try staff sign-in with a password and code only, and with a passkey from another address | Refused | Leave the code as a second option |
| TC-ADM-1.3 | Critical | Configuration | From outside, request the admin console, `master` realm and account pages on every public host | 404 for all | Forward the whole Keycloak host |
| TC-ADM-2.1 | High | Integration | While impersonating, call every operation that changes something | 404 every time, and nothing changed | Block only refunds |
| TC-ADM-2.2 | High | Integration | Impersonate without a reason; view three pages with one | 400; three events with the reason | Log only the start |
| TC-ADM-2.3 | High | Integration | Impersonate an accountant who works for A and B, from a request about A; try a staff account | Only A opens; refused | Copy the user's memberships into the session |
| TC-ADM-3.1 | High | Configuration | Request the dashboard in **every environment's** configuration, from outside and without a staff session | Never reachable | Remove sign-in from one environment file |
| TC-ADM-3.2 | High | Integration | Run every job type and read its message in Redis | Job name and IDs only | Put the pay link in the job |
| TC-ADM-3.3 | High | Integration | Try to cancel and start jobs through the dashboard and Redis; make a job fail with a customer's email in the error | Refused; only the error type is shown | Turn remote control on |

## Web app

| Test | Severity | Level | Do this | Passes when | Prove it |
|---|---|---|---|---|---|
| TC-WEB-1.1 | High | Integration | Send `Origin` values: the real one, `null`, `https://evil-app.duebird.test`, `https://app.duebird.test.evil.test`, `http://app.duebird.test` | Only the real one gets CORS headers | Use a pattern instead of an exact value |
| TC-WEB-1.2 | Critical | Staging | Read the headers of every kind of page, including errors and downloads. Store a script in each text field that staff can see, then open it as staff | All headers present; no script runs | Remove the policy from the error page |

## Design decisions without a story

| Test | Severity | Level | Do this | Passes when | Prove it |
|---|---|---|---|---|---|
| DT-01 | High | Integration | Reach OPA from another container; as the API, try to change a policy | No connection; permission denied | Expose OPA's port |
| DT-02 | High | Integration | With each service's Redis account, run every command it doesn't need on both instances | Refused; the worker can't connect to the sessions instance | Use one shared account |
| DT-03 | Medium | Integration | Stop the sessions Redis during use, then start it again | Requests get 503, never an anonymous or wrong user; service returns without help | Treat a missing session store as signed out |
| DT-04 | Medium | Integration | Use a file link after 5 minutes, with another method, and with a changed header. As the worker's storage account, overwrite a receipt | All refused | Sign for 7 days |
| DT-05 | Medium | Integration | Open the success page without paying | The page says the payment is being checked; the invoice stays unpaid | Trust the address bar |
| DT-06 | High | Configuration | Start sign-in with redirect addresses that differ by path, subdomain and scheme, in all three realms | All refused | Allow `*` in one client |
| DT-07 | Medium | Integration | Deliver one browser's sign-in response to another browser | Refused, and no session is created | Skip the `state` check |
| DT-08 | High | Configuration | Connect to Keycloak's database as every Duebird role | Permission denied | Share one database account |
| DT-09 | Critical | Configuration | Search images, configuration, environment and logs for the signing key; replace the key while the API is running | Found only in the secrets store; old tokens work until they expire; no downtime | Bake the key into an image |
| DT-10 | High | Operations | Restore a backup on another machine without its key | Unreadable | Back up without encryption |
| DT-11 | High | Configuration | Read the renderer container's settings and Chromium's version; send a page that never finishes | Non-root, read-only, no capabilities, no network; no known Critical flaw; stopped at 15 seconds and the next page renders | Start it with `--no-sandbox` |
| DT-12 | High | Operations | Compare staff accounts with the list of current staff every three months; use a disabled account | No extra accounts; refused, and its sessions are ended | Leave a test leaver active |
| DT-13 | Low | Staging | Open the form for a staff reason | It says that the customer can read this text | Remove the label |
