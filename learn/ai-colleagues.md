# Working with AI colleagues

AppSec work is half technical and half talking to people who want something different. GarSec has four colleagues with their own goals:

| Colleague | Role | Cares most about |
|---|---|---|
| [Hazem Wael](../docs/personas/product-manager.md) | Product manager | The launch date, and customers who finish signing up |
| [Karim Hassan](../docs/personas/tech-lead.md) | Tech lead | A system his small team can run |
| [Tarek Mansour](../docs/personas/platform-engineer.md) | Platform engineer | A fast pipeline that never stops the team |
| Omar Nabil | Engineering manager | Budget, people, and who carries which risk |

Omar has no brief yet. For him, use this: *careful and fair, wants the options and their costs, approves risks only when he understands them.*

## The meeting prompt

```text
Play <name> from <persona file> in a meeting with me. I'm the AppSec engineer.
Stay in character: use his goals, his pressures and his way of arguing.
- Raise one objection at a time and wait for my answer.
- Give in only if I describe a real attack or a real cost. "Best practice" isn't enough.
- Don't give in just to be polite. Don't be stubborn once I've answered well.
- Never explain security to me. That's my job here.
When I write "end meeting", leave the role. Tell me which argument convinced you, which one
was weak, and where I gave up something I shouldn't have.
```

## Tips

- **Bring one proposal and one fallback for each topic.** Decide beforehand what you won't give up.
- Explain a risk as a short story: who does it, how, and who gets hurt.
- **Losing an argument is a normal result.** In our own meetings, AppSec lost several. What matters is that the decision has an owner and is written down.
- An AI often agrees too quickly. If he accepts everything, write: "You gave in too easily. Argue as someone whose bonus depends on the launch date."

Write the result as meeting notes: topic, what you proposed, the objection, the decision, and who owns it.
