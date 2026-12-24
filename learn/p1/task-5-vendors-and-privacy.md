# Task 5 — Review vendors and personal data

**Your role.** Duebird sends data to four other companies and believes what they answer. It also stores data about people who never signed up. You check both.

**Why now.** What you send to a vendor becomes part of the contract and the code. Not sending a field is free today.

## Read first

The [vision](../../docs/00-inception/vision.md), and in [`stories.md`](stories.md) the stories about payments (E6), tax and PDFs (E9), and reminders (E11).

## Do it

**Part 1: vendors.** There are four: payment, tax, SMS and email. For each, write:

1. What Duebird **must** send, field by field. Then try to remove something.
2. What comes **back**, and what Duebird does with it.
3. **The worst case if that vendor is hacked.** Not if it goes down, but if it starts to lie.
4. What Duebird does when the vendor doesn't answer.

**Part 2: personal data.** Look at it through the eyes of a **payer**: a person who received an invoice and never chose Duebird.

5. List what Duebird knows about them, why, and how long it's needed.
6. Go through the seven LINDDUN questions: could their data be *linked* across businesses, could it *identify* them where it shouldn't, could it be *disclosed*, are they *unaware*, and so on. Two may not apply. Say why.
7. Turn at least three answers into rules that can be tested.
8. Save as `my-work/p1-5-vendors-privacy.md`.

## Tips

- **An answer from a vendor is input from outside,** just like a form filled in by a stranger. It arrives over a trusted connection, but that says nothing about what's in it.
- Follow one piece of text from a vendor until it reaches a person's screen. Who checks it on the way?
- Links are personal data too when they open someone's invoice. Where does a link leave traces?
- "Delete my data" and "keep invoices for the tax office" are both reasonable. What stays, and what goes?

## Stuck? Learn it here

- [Privacy threat modeling](https://developer.mozilla.org/en-US/docs/Web/Privacy/Threat_modeling), MDN: the same four questions as security threat modeling, asked about people.
- [Threat modeling frameworks](https://developer.mozilla.org/en-US/docs/Web/Security/Threat_modeling/Frameworks), MDN: example questions for each letter of LINDDUN.
- [LINDDUN](https://linddun.org/): the original, with cards for each kind of threat.

## Done when

- [ ] You removed at least one field from what's sent to a vendor.
- [ ] Every vendor has a worst case that isn't "it's offline".
- [ ] You wrote a rule that protects a payer from Duebird itself, not from an attacker.

## Ask for a review

```text
The guide is learn/p1/task-5-vendors-and-privacy.md and my file is
my-work/p1-5-vendors-privacy.md. First be the hacked tax vendor: what would you answer to
cause harm, and does my review stop you? Then be a payer: what would surprise you?
Don't open docs/01-requirements/.
```

## Model answer

[`vendor-reviews.md`](../../docs/01-requirements/vendor-reviews.md) and [`privacy-review.md`](../../docs/01-requirements/privacy-review.md)
