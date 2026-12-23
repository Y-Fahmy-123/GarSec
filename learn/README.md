# Learn with GarSec

GarSec follows one product, Duebird, from the first planning decision to maintenance. In every phase you do the work an Application Security Engineer would do there.

You get three things from it:

1. **The whole lifecycle.** You see what the AppSec engineer does at each stage, and how each stage uses the one before.
2. **Help when you're stuck.** Every task lists tips and a few good resources. Learn the idea there, then use it here straight away.
3. **Practice with feedback.** You do each task yourself. An AI assistant reviews your work, and then you compare it with a model answer.

## How to work

1. **Fork the repository.** Put your own work in a folder named `my-work/`, using the file names in each guide.
2. **Read the task guide,** and nothing it links to as a model answer.
3. **Do the task yourself.** A rough answer of your own teaches you more than a perfect one you read.
4. **Ask an AI to review it** with the prompt in the guide. See [working with an AI reviewer](ai-reviewer.md).
5. **Fix it,** once.
6. **Open the model answer** and compare. Write down what you missed and *why* you missed it.

**The model answers aren't perfect.** They were made for this project and have been checked, but not by an independent expert. If your answer is different, find out which one is right. If you found something they missed, open an issue.

## Phases

| Phase | What you do | Guides |
|---|---|---|
| P0 Inception | Classify data, choose a security baseline, agree how bugs are rated | Documents ready; guides to come |
| P1 Requirements | Write abuse cases and testable security criteria | Documents ready; guides to come |
| **P2 Architecture and threat modeling** | Review a design, test risky ideas, model threats, decide what to do | **[Start here](p2/README.md)** |
| P3 to P8 | Pipeline, code review, testing, release, operations, maintenance | Later |

## What you need

Git, a text editor, and an AI assistant that can read files. The spikes also need Docker. Diagrams are written in Mermaid, which GitHub shows as pictures; pen and paper is fine for a first draft.
