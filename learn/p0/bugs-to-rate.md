# Eight bugs to rate

For [task 5](task-5-rate-and-accept.md). All of them are invented for this exercise. Rate each with the [bug bar](../../docs/00-inception/bug-bar.md) and write one sentence of reasoning.

| | What the tester found |
|---|---|
| **A** | An accountant can read the PDF of a **draft** invoice from any other business by changing a number in the address. The PDF shows a customer's name and an amount. CVSS v4 score: 5.3, Medium. |
| **B** | Duebird's public marketing page doesn't send one recommended security header. Nobody found a way to use that. |
| **C** | A viewer can rename a saved report in their own business. Viewers shouldn't be able to change anything. |
| **D** | A support agent can delete entries from the audit log of any business, using a hidden button that was left in the staff tool. |
| **E** | Anyone with a free account can upload a special file that stops PDF creation for **every** business for ten minutes. They can repeat it. |
| **F** | A rare error page shows a few characters of memory to anyone who triggers it. In 1 of 200 tries, those characters included the secret that proves payment messages are genuine. |
| **G** | A library in the API has a published flaw with a CVSS score of 9.8. The flaw is in a function that Duebird never calls. The tester confirmed that with a code search and a test. |
| **H** | Tax is rounded wrongly, so some invoices are one cent too low. It always happens, for everybody, without anyone doing anything unusual. |
