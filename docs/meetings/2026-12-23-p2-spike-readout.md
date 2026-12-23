# P2 spike readout — 2026-12-23

| | |
|---|---|
| Attendees | Karim Hassan (tech lead), Youssef Fahmy (AppSec), Omar Nabil (engineering manager), Mariam Adel (product manager) |
| Purpose | Decide the four ADRs that were waiting for spikes |
| Pre-read | [`spike-results/`](../02-design/spike-results/) |

Simulated meeting; see the briefs in [`docs/personas/`](../personas/).

## Decisions

| ADR | Decision |
|---|---|
| ADR-002 | **Accepted.** Karim withdrew his objection: the loop costs about one second a night. |
| ADR-004 | **Accepted with changes:** remote control off, no delay longer than 5 minutes, error details not stored. |
| ADR-005 | **Accepted after a redesign.** Reverses item 3 of the [22 December meeting](2026-12-22-p2-design-review.md). |
| ADR-006 | **Accepted with changes:** a custom seccomp profile for the renderer only. |

## The one that was argued

AppSec's own compromise from the last meeting led to an account takeover. Three options were on the table:

| Option | For | Against | Outcome |
|---|---|---|---|
| Block the dangerous Keycloak actions one by one | Smallest change | We already missed one of the two. A Keycloak upgrade can add another. | Rejected |
| Drop SSO from v1.0 | Safest | Mariam: a pilot customer signed because of it | Rejected |
| Never link; keep provider identities in their own realm | The attack has nothing to take over | Karim: a third realm to configure. People who work across organizations sign in directly. | **Chosen** |

Mariam checked the pilot accounting firm: their accountants already sign in directly, because they use the firm's email addresses and not their clients'. The new rule costs them nothing.
