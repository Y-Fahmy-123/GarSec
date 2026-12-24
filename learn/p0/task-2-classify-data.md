# Task 2 — Classify the data

**Your role.** You decide how much protection each kind of data gets, so that nobody has to decide it again for every feature.

**Why now.** Developers will soon ask "can I write this to the log?" and "how long may this link work?". With a classification, the answer is a lookup and not an opinion.

## Read first

The [product vision](../../docs/00-inception/vision.md) and your file from task 1.

## Do it

1. **Define three or four levels**, for example *restricted, confidential, internal, public*. Give each one a rule that someone can follow, such as "never written to logs".
2. **List the data** Duebird will hold. Go through the 13 features one by one. Aim for 12 to 15 kinds.
3. For each kind, write: level, where it will live, who may use it, and **two different impacts**: what happens if it *leaks*, and what happens if it's *changed*.
4. Choose the **five crown jewels**: what Duebird can't survive losing. Put them in order and defend the order.
5. Save as `my-work/p0-2-data.md`.

## Tips

- **"If changed" is the column people skip, and for a payment product it matters more.** Nobody dies when a paid amount leaks. What if it can be edited?
- Some data isn't in the database. Think about secrets, source code, logs, and messages that wait to be sent.
- If half of your data is in the top level, the top level means nothing.
- A mixed file or log line gets the highest level of anything inside it.
- A crown jewel doesn't have to be data. It can be a *property*, such as "customers can't see each other".

## Stuck? Learn it here

- [Secure Product Design](https://cheatsheetseries.owasp.org/cheatsheets/Secure_Product_Design_Cheat_Sheet.html), OWASP: why protection should follow value.
- [Secure by Design checklist](https://owasp.org/projects/secure-by-design-framework?tab=checklist), OWASP: see "Data Management & Protection" for what a classification is used for later.

## Done when

- [ ] Every kind of data has both impacts.
- [ ] Your list includes something that isn't in a database table.
- [ ] You can say in one sentence why jewel 1 comes before jewel 2.

## Ask for a review

```text
The guide is learn/p0/task-2-classify-data.md and my file is my-work/p0-2-data.md.
Use docs/00-inception/vision.md. Ask me about three features whose data I may have missed,
without naming the data. Then argue for a different order of my crown jewels.
Don't open docs/00-inception/data-classification.md.
```

## Model answer

[`data-classification.md`](../../docs/00-inception/data-classification.md)
