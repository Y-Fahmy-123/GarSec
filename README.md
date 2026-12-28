# GarSec — Duebird edition

> **GarSec** takes its name from the *garboard*: the first plank fastened to a ship's keel, which every other plank is built on. The project's idea is the same: security laid in at the first step of building software, with everything after it resting on that.
>
> **Training project.** Duebird is a fictional invoicing and payments SaaS, built in the open through a full secure software development lifecycle as a hands-on resource for people learning Application Security and DevSecOps. Duebird Inc. is not a real company.

**Status:** P2 Architecture and threat modeling done, apart from an independent review of the threat model. P3 Platform and pipeline is under way: design agreed, risks negotiated; building next. This repository is private until the v1.0 release.

## What this project is

One person playing a small company's tech lead and AppSec engineer, building a real product from the first planning decision to production and maintenance, and applying each security practice in the phase where it belongs: threat modeling at design, review during build, testing before release, detection after launch.

## Learn with it

GarSec is built for people learning/practicing Application Security and DevSecOps:

1. **See the whole real-world lifecycle,** and what an AppSec engineer does at each stage.
2. **Learn as you go.** Each task has tips and resources for the parts you don't know yet.
3. **Practise with feedback.** Do each task yourself, have an AI review it, then compare with a model answer.

**[Start here](learn/README.md).** Guides exist for P0, P1 and P2 so far.

## Run it

[Run Duebird on your own machine](app/RUN-LOCALLY.md) takes you from nothing to a paid invoice. You need Docker and Git.

## Where things are

| Path | What's there |
|---|---|
| `learn/` | Task guides, resources and AI review prompts for learners |
| `docs/00-inception/` | Vision, data classification, ADRs, ASVS baseline, bug bar, risk acceptance policy, security Definition of Done |
| `docs/01-requirements/` | User stories with abuse cases and security criteria, sensitive flows, vendor and privacy reviews, API contract review |
| `api/openapi.yaml` | The API contract, written before the code |
| `docs/02-design/` | Architecture, data model, and the P2 threat modeling work |
| `docs/03-platform/` | The platform design: from a commit to production |
| `app/` | The product itself, and [how to run it](app/RUN-LOCALLY.md) |
| `platform/` | What the platform is built from, and the checks that prove it works |
| `docs/adr/` | Architecture decision records |
| `docs/personas/` | Briefs for the simulated colleagues the AppSec engineer works with |
| `docs/meetings/` | Notes from decisions made with those colleagues |
| `security/` | Threat model, security test plan, risk register and, later, findings |

## Phases

| Phase | Status |
|---|---|
| P0 Inception and planning | Done |
| P1 Requirements | Done |
| P2 Architecture and threat modeling | Done, except an independent review |
| P3 Platform and pipeline | In progress |
| P4 Implementation | |
| P5 Verification | |
| P6 Release | |
| P7 Operations | |
| P8 Maintenance | |
