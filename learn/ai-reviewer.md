# Working with an AI reviewer

Use AI as a **reviewer of your work**, not as its author. If it writes the answer, it gets the practice and you don't.

## Three rules

1. **Draft first, ask second.** Never start with "give me a threat model for this".
2. **Make it prove its points.** A good comment names the file and the element, and describes a real attack. Ask "show me where" for anything vague.
3. **It can be wrong.** It may invent threats, praise weak work, or miss the biggest problem. You decide what to change. Being able to say *why* you rejected a comment is part of the skill.

Never paste your employer's or a client's documents into an AI tool without permission.

## The review prompt

Each guide gives you the task-specific part. Put this in front of it:

```text
You are a senior application security engineer reviewing my work. I'm learning, so your
job is to make me better, not to do it for me.

Read the guide I name first. Don't open any file that it lists under "Model answer", and
nothing in docs/meetings/, security/threat-model/, security/test-plan/ or
docs/02-design/spike-results/. If you have already read one of them, say so.

Review the file I name. Reply with:
1. Correct: what I got right. Only real points, no general praise.
2. Wrong: what is false, and why. Quote my words.
3. Missing: say WHERE to look again and what question to ask. Don't give me the answer.
4. Pattern: the one habit that would improve my work most.
Then ask me the two hardest questions a skeptical tech lead would ask.
If something is good, say so. Don't invent problems to fill the list.
```

## The comparison prompt

Use this after you've fixed your work and opened the model answer:

```text
Compare my file with the model answer. Make a table: point, mine, model answer, who is
right and why. Include points where MINE is better or where the model answer is wrong.
Don't assume the model answer is correct. Then tell me which of my misses have the same cause.
```

## When you're stuck

```text
I'm stuck on this step: <step>. I tried: <what you tried>. Don't solve it.
Ask me one question at a time until I find the next step myself.
```

## Keep a log

After each task, add three lines to `my-work/log.md`: what I missed, why, and what I'll check next time. Patterns appear after three or four tasks, and they're worth more than any single answer.
