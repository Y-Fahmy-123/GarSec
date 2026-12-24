# Task 4 — Choose a security baseline

**Your role.** You turn "make it secure" into a list. A published standard saves you from inventing one, and from forgetting the boring parts.

**Why now.** The list decides what the stories, the tests and the reviews will check. It's also your answer when someone asks "who says we need that?"

**The standard** is OWASP ASVS 5.0, the Application Security Verification Standard. It has three levels. The vision promises level 2. Is that right?

## Do it

1. Read the introduction of the ASVS and write two sentences: **why level 2, and not the one above or below?**
2. Open [`asvs-worksheet.csv`](asvs-worksheet.csv). It has 40 requirements about APIs, file handling, passwords and encrypted connections. The complete list has 253.
3. Fill in the last three columns:

| Status | Use it when |
|---|---|
| Applicable | Duebird's own code or settings must do this |
| Applicable (Keycloak) | Keycloak, the sign-in server that Duebird uses, does it, and you check its settings |
| Risk accepted | It applies, but the team won't do it in this version. Needs a very good reason |
| Not applicable | Duebird has no such feature. **Name the change that would make it apply** |

4. In `how_to_check`, write how someone would prove it: code review, a test, or a look at the settings.
5. Save the file as `my-work/p0-4-asvs.csv`, and your two sentences as `my-work/p0-4-asvs.md`.

## Tips

- **"Not applicable" is the most abused answer.** "We don't have that feature" is a reason. "It's a lot of work" isn't.
- Using Keycloak doesn't make a requirement disappear. Someone still has to switch the setting on.
- You can shrink the list by **shrinking the product**. What disappears if uploads allow only images and PDFs?
- Some requirements won't make sense yet. Write "ask" and a question. That's an honest result.
- Duebird's team runs everything on one computer. Is there anything here that you'd argue about?

## Stuck? Learn it here

- [OWASP ASVS](https://owasp.org/projects/asvs), the project page: download version 5.0 and read the part about levels.
- [ASVS in the OWASP Developer Guide](https://devguide.owasp.org/03-requirements/05-asvs): how teams use it. It still describes version 4, so the numbers differ.

## Done when

- [ ] All 40 rows have a status and a reason.
- [ ] Every "not applicable" names what would change it.
- [ ] You have at most three accepted risks, and you'd be willing to defend them.

## Ask for a review

```text
The guide is learn/p0/task-4-security-baseline.md. My files are my-work/p0-4-asvs.csv and
my-work/p0-4-asvs.md. Use docs/00-inception/vision.md. List the five rows where my reason is
weakest and say why. Don't tell me the right status.
Don't open docs/00-inception/asvs-baseline.md or asvs-l2-baseline.csv.
```

## Model answer

[`asvs-baseline.md`](../../docs/00-inception/asvs-baseline.md) for the reasoning, [`asvs-l2-baseline.csv`](../../docs/00-inception/asvs-l2-baseline.csv) for each row. A few rows changed during P2, and the reasons say so.

*The requirement texts come from [OWASP ASVS 5.0.0](https://github.com/OWASP/ASVS), licensed CC BY-SA 4.0. The worksheet is shared under the same licence.*
