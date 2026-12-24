# Eight bugs to rate: model answers

> **Model answers.** Rate them [yourself](bugs-to-rate.md) first.

| | Severity | Why |
|---|---|---|
| **A** | **High** | It crosses from one business to another. That's a crown jewel, so it starts at High whatever CVSS says. "The attacker needs an account" doesn't lower it, because anyone can sign up. |
| **B** | **Low** | A gap in defence with no way to use it. |
| **C** | **Medium** | Someone does more than their role allows, inside their own business. No money, no other business. |
| **D** | **High** | It reaches a crown jewel, the audit trail. Needing staff access normally lowers a rating by one level, but not when the result reaches every business. |
| **E** | **Medium, and you should object to the bug bar** | The bug bar has **no rule for availability**. Medium fits "abuse that costs money or reputation" best. High is a fair answer if you argue that every business is affected. The best answer is to say that the bar needs a rule for outages. |
| **F** | **Critical** | Rate the end of the chain. With that secret, an attacker can send false payment messages and mark invoices as paid. "1 in 200" is no protection: a script can try 200 times in a minute. |
| **G** | **Low** | The score describes the library, not Duebird. The dangerous function can't be reached, **and somebody proved it**. Still update the library, because a later change could start calling that function. Without the proof, treat it as serious. |
| **H** | **Not a security bug** | It's a real bug about money, and it may be urgent. But nobody attacks anything. Send it to the normal bug list. If someone could *cause* the rounding error on purpose to gain money, it would be High. |

## What this exercise shows

- **CVSS and the bug bar disagree on A and G**, in opposite directions. CVSS doesn't know what matters to Duebird, or whether the code is ever used.
- **A bug bar is never finished.** E shows a gap in ours. In a company you would now propose a change, and get it agreed before the next outage rather than during it.
- If your answer is one level away from ours and you gave a reason from the bug bar, that's a discussion, not a mistake.
