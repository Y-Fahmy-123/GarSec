# Task 4 — Set limits

**Your role.** Some attacks use only normal requests, just too many of them. No scanner can find that, because each request is allowed. Somebody has to decide **how much is too much.**

**Why now.** A limit is a business decision, so the product manager has to agree. It's also much easier to build in from the start.

## Read first

[`stories.md`](stories.md) and your abuse cases.

## Do it

1. Find **six to eight flows** where many allowed requests cause harm. Look for: money that goes out, messages that cost money, messages that annoy strangers, work that is heavy for the server, and rewards.
2. For each flow, fill in a row:

| Column | Question |
|---|---|
| Harm | Who loses what, if this happens a thousand times? |
| Normal use | What does a busy, honest customer do? |
| Limit | A number, for a period |
| Counted per | IP address, person, or business? Why that one? |
| When it's reached | Refuse, slow down, ask for MFA, or warn someone? |

3. Sort all other operations into three or four **classes**, such as "ordinary", "sensitive" and "expensive", with one limit for each class.
4. Find one flow where **no sensible number exists**, and write what you'd do instead.
5. Save as `my-work/p1-4-limits.md`.

## Tips

- **Think about your best customer first.** One of Duebird's customers is an accounting firm that works for 12 businesses. What does the last day of the month look like there?
- Counting per IP address is weak when the caller controls it, and unfair when a whole office shares one.
- What happens if twenty requests arrive in the same second, one below the limit?
- A limit that nobody hears about protects less. Who gets the message?

## Stuck? Learn it here

- [OWASP API Security Project](https://owasp.org/projects/api-security-project): see API4, about using too many resources, and API6, about sensitive business flows. The difference between them is the point of this task.
- [Business logic testing](https://owasp.org/www-project-web-security-testing-guide/stable/4-Web_Application_Security_Testing/10-Business_Logic_Testing/), OWASP: how testers look for missing limits.

## Done when

- [ ] Every limit has a number, a period and something it's counted per.
- [ ] You can explain each number with an honest customer in mind.
- [ ] One of your flows is about a reward, or about people who aren't customers.

## Ask for a review

```text
The guide is learn/p1/task-4-set-limits.md and my file is my-work/p1-4-limits.md.
For each limit, play two people: an honest customer who gets blocked, and an attacker who
stays just below it. Which of my limits fails for one of them?
Don't open docs/01-requirements/.
```

## Model answer

[`sensitive-flows.md`](../../docs/01-requirements/sensitive-flows.md). Your numbers will differ. Compare the *flows* and what each limit is counted per.
