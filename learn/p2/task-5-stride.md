# Task 5 — Find threats with STRIDE

**Your role.** You ask "what can go wrong?" in a way that doesn't depend on being inspired that day.

**Why now.** You have a picture. Every element in it can now be questioned once, for each kind of threat.

| | Means | Breaks |
|---|---|---|
| **S** Spoofing | Pretending to be someone or something else | Authentication |
| **T** Tampering | Changing data or code | Integrity |
| **R** Repudiation | Denying an action, with no proof | Accountability |
| **I** Information disclosure | Showing data to the wrong person | Confidentiality |
| **D** Denial of service | Making something unusable | Availability |
| **E** Elevation of privilege | Doing more than you're allowed to | Authorization |

## Do it

**First pass, per element.** Start with the money diagram.

1. For each element, write **what only it holds or does.** This one line decides the quality of everything after it.
2. Fill a table of elements against S, T, R, I, D, E. Outside parties get S and R; processes get all six; stores get T, R, I, D.
3. Every cell gets a threat ID or a reason for having none. **Never leave a blank.**
4. Write each threat as one sentence: who, does what, and what happens.

**Second pass, per interaction.** Take each flow that crosses a trust boundary. Ask what could go wrong *because of the two parts together*, even if each is fine alone.

**Third pass, cross-check.** Match every abuse case (AB-…) in the [stories](../../docs/01-requirements/user-stories.md) to a threat. A leftover abuse case is a hole in your model.

Save as `my-work/stride-<area>.md`.

## Tips

- **"SQL injection in the database" is a habit, not a threat.** Which query, whose input, whose data?
- Aim at the right element. "An attacker steals the user's password" is a threat to the user, not to the API.
- If the same sentence fits three elements, it's too general for all of them.
- Don't write fixes yet. Thinking about fixes makes people stop looking for threats.
- R and D are skipped most often. Ask: *if this were denied in court, what would we show?*

## Stuck? Learn it here

- [Threat Modeling Guide for Software Teams](https://www.martinfowler.com/articles/agile-threat-modelling.html), on Martin Fowler's site: STRIDE for real teams, with examples.
- [Threat Modeling Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Threat_Modeling_Cheat_Sheet.html), OWASP.
- [Perform threat modeling](https://developers.ucdavis.edu/guidelines/SDL/5-perform-threat-modeling), UC Davis: introduces both per-element and per-interaction.
- [Business logic vulnerabilities](https://portswigger.net/web-security/logic-flaws), PortSwigger: free labs. Do two before the money diagram.

## Done when

- [ ] No blank cells.
- [ ] Every threat names something specific to Duebird.
- [ ] Every abuse case is matched.
- [ ] At least one threat came from the second pass only.

## Ask for a review

```text
The file is my-work/stride-<area>.md and its diagram is my-work/dfd-<n>.md. Check three
things: threats aimed at the wrong element, sentences so general they'd fit any product,
and "none" reasons that are really excuses. For missing threats, name only the cell.
```

## Model answer

[Tenant data](../../security/threat-model/1-tenant-data.md) · [Money](../../security/threat-model/2-money.md) · [Staff](../../security/threat-model/3-staff.md) · [Identity](../../security/threat-model/4-identity.md) · [Worker and queue](../../security/threat-model/5-worker-queue.md)
