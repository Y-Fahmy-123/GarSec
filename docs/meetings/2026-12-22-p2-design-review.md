# P2 design review — 2026-12-22

| | |
|---|---|
| Attendees | Karim Hassan (tech lead), Youssef Fahmy (AppSec), Omar Nabil (engineering manager), Mariam Adel (product manager, for items 3 and 4) |
| Purpose | Agree what changes in ADR-002 to ADR-009 before they're accepted |
| Pre-read | [`architecture-review.md`](../02-design/architecture-review.md) |

Simulated meeting; see the briefs in [`docs/personas/`](../personas/).

## Agreed without debate

Karim accepted these as soon as he saw the requirement or the attack: 002-F3, 003-F2, 004-F1, 004-F2, 004-F4, 005-F1, 005-F3, 005-F4, 006-F2, 007-F1, 007-F2, 008-F1, 008-F2, 008-F4.

On 005-F1 he said he had read "automatically link" as a convenience setting and hadn't considered that the tenant controls what its provider says.

## Debated

| # | Finding | AppSec asked for | Pushback | Outcome |
|---|---|---|---|---|
| 1 | 003-F1: OPA fails open | Deny when OPA doesn't answer | Karim: a slow policy engine would then take the whole product down, and he gets the call. 50 ms is also tight on a busy laptop. | **Agreed, with his fix to the timeout.** Deny and return 503, but the timeout goes to 250 ms and OPA moves next to the API on a local socket. Failing closed on a 50 ms limit really would have caused outages. |
| 2 | 002-F1: worker bypasses row-level security | Remove `BYPASSRLS`; one transaction per organization | Karim: the nightly run might become too slow; nobody has measured it. He also argued Medium, because it needs a second bug. | **Agreed, if the numbers hold.** Spike 1 measures it. Omar kept it at **High**: the worker handles untrusted content, so the second bug is likely. |
| 3 | 005-F2: a tenant's sign-in provider opens other tenants | A session from tenant A's provider only opens A | Mariam: the pilot customer **is** an accounting firm working for 12 businesses. They would have to sign in 12 times. | **Changed.** Opening another organization asks for the user's own Duebird MFA code, once per session. Whoever controls the provider can't produce that code, so the attack still fails. AppSec added one condition: MFA can't be set up from such a session, or the attacker would register their own. AppSec's version was safe but unusable for the first customer. |
| 4 | 005-F5: session length | 12 hours idle, 14 days at most | Mariam: people would sign in every morning. Karim: refunds already need a fresh MFA check. | **AppSec conceded.** Members: 3 days idle, 30 days at most. Staff limits stay as proposed (30 minutes, 8 hours). The MFA check protects the money. |
| 5 | 007-F4: malware scanning | Scan uploads before download | Karim: a scanner needs over 1 GB of memory, about as much as the rest of the worker side. | **Risk accepted (RA-003)**, Medium, 90 days, approved by Omar. |
| 6 | 006-F1: separate renderer container | Move Chromium out of the worker | Karim: one more container to run. | **Agreed**, once he saw the memory moves rather than doubles. Spike 3 confirms it. |
| 7 | 004-F3: second Redis | Split sessions from jobs | Karim: is it worth it? | **Agreed.** An idle Redis uses a few megabytes. |
| 8 | 004-F5: `celery-node` is abandoned | Replace it | Karim agreed, but didn't want to choose blind. | **Spike 2 decides.** |
| 9 | 008-F3: staff can move money while impersonating | Block money actions | Karim offered more: make impersonation read-only. Support only needs to look. | **Agreed, and simpler** than the original request. |
| 10 | 009-F2: no egress proxy | Add one now | Karim: the safe client already covers this, and the proxy is platform work. | **Deferred to P3**, tracked as a ticket, because P3 builds the network. |
| 11 | 009-F3: exceptions for the mock vendors | Rated Medium | Karim: nothing is exposed unless someone writes that exception, and the CI rule would flag it. | **Lowered to Low.** He was right about the likelihood. The fix stays. |

The remaining findings were accepted as tickets: 002-F2, F4, F5; 003-F3, F4; 004-F6; 005-F6; 006-F3, F4; 007-F3, F5, F6; 008-F5, F6; 009-F1, F4; ARC-F1, F2.

## Status of the ADRs

| ADR | Status | Why |
|---|---|---|
| ADR-003, 007, 008, 009 | **Accepted** | Changes made; ADR-008 passed its second review |
| ADR-002 | Proposed | Waiting for spike 1 |
| ADR-004 | Proposed | Waiting for spike 2 |
| ADR-005 | Proposed | Passed its second review on paper; spike 4 must show Keycloak can do it |
| ADR-006 | Proposed | Waiting for spike 3 |

## Action items

| Owner | Action | Due |
|---|---|---|
| Karim | Revise ADR-002 to ADR-009 and `architecture.md` | 2026-12-22, done |
| Youssef | Add the new criteria and abuse cases to `user-stories.md`; record RA-003 | 2026-12-22, done |
| Developers | Run the four spikes in [`spikes.md`](../02-design/spikes.md) | Before the ADRs above are accepted |
| Platform engineer | Egress proxy (009-F2) | P3 |

## What this meeting showed

AppSec changed its position on four points (3, 4, 10 and 11). In item 3 the first proposal would have been removed the week the pilot customer started, which is worse than a weaker control that stays. Every cross-tenant finding held.
