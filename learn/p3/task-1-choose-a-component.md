# Task 1 — Choose a component by testing it

## Your role

The platform engineer can't install MinIO: its project is no longer maintained. He asks you, the AppSec engineer, which file store Duebird can use instead. He'll run it, so he has to agree with your reasons.

## Why now

Nothing uses the file store yet, so changing it costs one configuration file. After launch it means moving every customer's receipts.

## Read first

- [ADR-007](../../docs/adr/ADR-007-file-storage.md). Stop there: don't open ADR-011, or anything in `platform/file-store/`.
- [Data classification](../../docs/00-inception/data-classification.md), for what the store holds.

## Do it

1. List every promise ADR-007 makes that depends on the **product**. Turn each one into something you can test with a request.
2. Pick two candidates that speak the S3 protocol. For each, find out who maintains it, when it was last released, and which security flaws it has had.
3. Run both in Docker and test your list. For everything that must be **refused**, also test a version that must be **allowed**.
4. Scan each container for open ports. What answers without a password?
5. Test the clean-up promise with ADR-007's exact path layout.
6. Write a one-page ADR in `my-work/p3-file-store.md`: the decision, the evidence, the conditions, and what you didn't test.

## Tips

- **"It accepted my setting" isn't evidence.** Look for the effect: is the file really gone, is it really unreadable on disk?
- Look up flaws that break what *you* depend on. A flaw in a function you never use matters less.
- A popular tutorial may still point to an abandoned image. Check the date.
- Every candidate will have a problem. You're choosing which problems you can live with.

## Stuck? Learn it here

- [Boto3: presigned URLs](https://docs.aws.amazon.com/boto3/latest/guide/s3-presigned-urls.html): how to make and use a signed link in Python.
- [Amazon S3: lifecycle rules](https://docs.aws.amazon.com/AmazonS3/latest/userguide/intro-lifecycle-filters.html): what a clean-up rule can match. Read this before step 5.
- [OpenSSF: evaluating open source software](https://best.openssf.org/Concise-Guide-for-Evaluating-Open-Source-Software): a short checklist for step 2.
- [OSV](https://osv.dev/): search a project's known flaws by name.

## Done when

- Every promise from step 1 has a result: yes, no, or not tested.
- Every "refused" result has an "allowed" partner.
- Your ADR says why you'd choose differently if one fact changed.

## Ask for a review

Use the prompt in [working with an AI reviewer](../ai-reviewer.md) with this task part:

```text
Task: I chose a file store to replace MinIO, based on ADR-007's requirements.
Check especially:
- Which promise in ADR-007 did I not test?
- Which of my results only shows that a setting was accepted, not that it works?
- What would the platform engineer object to?
```

## Model answer

[ADR-011](../../docs/adr/ADR-011-file-store.md), and the [check](../../platform/file-store/README.md) behind it.
