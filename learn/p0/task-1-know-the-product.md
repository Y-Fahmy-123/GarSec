# Task 1 — Get to know the product

**Your role.** The founders have written a vision. You read it differently from everyone else: they ask what it does for people, and you ask what it could do **to** people.

**Why now.** Every later decision depends on knowing who could be hurt. If you start with vulnerabilities, you'll protect the things you know how to attack instead of the things that matter.

## Read first

The [product vision](../../docs/00-inception/vision.md), all of it. It isn't a security document, and that's normal.

## Do it

1. Explain Duebird in **three sentences** to someone who has never sent an invoice.
2. List everyone involved, including people who never signed up. For each: what do they want, and what could they lose?
3. Choose **five of the 13 features**. For each, finish this sentence: *"The worst thing that could happen here is…"* Use people and money, not technical words.
4. List the people who might want to cause harm. Include at least two who have a **normal account**.
5. Write the **headline that would end this company**, in one sentence.
6. Write three questions that the vision doesn't answer and that you'd ask the product manager.
7. Save as `my-work/p0-1-product.md`.

## Tips

- "SQL injection" isn't a worst thing. "Every customer's client list is for sale" is.
- The people with the least power are easy to forget. Who receives messages from Duebird without ever choosing it?
- What a product decides **not** to do is a security decision too. Read the non-goals again.

## Stuck? Learn it here

- [The Four Question Framework](https://shostack.org/files/papers/The_Four_Question_Framework.pdf), Adam Shostack: this task is the first question, "what are we working on?"
- [Secure Product Design](https://cheatsheetseries.owasp.org/cheatsheets/Secure_Product_Design_Cheat_Sheet.html), OWASP: read the short part about product inception.

## Done when

- [ ] A friend outside IT understands your three sentences.
- [ ] Your worst cases name a person or a business that is harmed.
- [ ] At least two of your attackers have a legitimate account.

## Ask for a review

```text
The guide is learn/p0/task-1-know-the-product.md and my file is my-work/p0-1-product.md.
Compare it only with docs/00-inception/vision.md. Which person or feature did I treat too
lightly? Which of my worst cases is really a technical bug and not a harm?
```

## Model answer

This task has no single right answer. Keep your file: in task 2 you'll see whether your worst cases match the crown jewels.
