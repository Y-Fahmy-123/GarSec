# Task 2 — Review the design

**Your role.** The tech lead has written eight architecture decision records (ADRs). You say what must change before they're accepted. He'll push back, so bring attacks, not opinions.

**Why now.** Changing a sentence in an ADR takes minutes. Changing the same decision after the code exists takes weeks.

## Read first

Get the first draft with `git checkout ba7e1b2`. Read `docs/02-design/architecture.md`, then `docs/adr/ADR-002` to `ADR-009`. Keep `docs/01-requirements/user-stories.md` open. Copy your notes out before you switch back to `main`.

## Do it

1. For each ADR, list the security criteria (SC-…) that it touches. Use the story IDs and search for keywords.
2. For each criterion ask: **does this design make it true, make it impossible, or say nothing?**
3. Then ask six questions:
   - What happens when this part **fails**: does it allow or deny?
   - What does it **trust**, and who controls that?
   - What can an attacker reach **after** breaking this part?
   - Which **credentials** does it hold, and does it need them all?
   - What did the author call a **benefit** that is really a cost?
   - What is **missing** that another ADR assumes?
4. Write each finding as: what's wrong, the attack, how severe, what to change, and whether it blocks acceptance.
5. Save it as `my-work/p2-design-review.md`.

## Tips

- Read the "Consequences" section most carefully. Authors often write the weakness down without seeing it.
- "Not best practice" isn't a finding. If you can't describe an attack, ask a question instead.
- Approving is allowed. A review that blocks everything gets ignored.

## Stuck? Learn it here

- [Architecture Decision Record](https://www.martinfowler.com/bliki/ArchitectureDecisionRecord.html), Martin Fowler: what an ADR is and why teams keep them.
- [Secure design review and threat modeling](https://www.microsoft.com/en-us/securityengineering/sdl/practices/secure-by-design), Microsoft: where this activity fits.
- [Row security policies](https://www.postgresql.org/docs/18/ddl-rowsecurity.html), PostgreSQL: needed for ADR-002. Look for who is *not* affected by a policy.
- [Keycloak server administration](https://keycloak.org/docs/latest/server_admin/): needed for ADR-005. Read the part on first login through an outside identity provider.

## Done when

- [ ] Every ADR has a verdict: accept, accept with conditions, or rework.
- [ ] Every blocking finding describes an attack in one or two sentences.
- [ ] You checked at least one of your claims by reading documentation or testing it.

## Ask for a review

```text
The file is my-work/p2-design-review.md. It reviews docs/adr/ADR-002 to ADR-009 as they
were at commit ba7e1b2. Judge three things: is each attack real, is each severity right by
docs/00-inception/bug-bar.md, and which ADR did I read least carefully?
```

## Model answer

[`architecture-review.md`](../../docs/02-design/architecture-review.md), then [the meeting](../../docs/meetings/2026-12-22-p2-design-review.md), where AppSec didn't win every point.
