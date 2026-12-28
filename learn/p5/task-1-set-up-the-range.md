# Task 1 — Set up the range

## Your role

Before you can test, you need a target you're allowed to break and a way to see and replay every request. You stand up the running product, put an intercepting proxy in front of it, and prove you can capture a request, change one field, and send it again.

## Why now

A dynamic test is only as good as your ability to repeat it. "It failed once" isn't a finding; "here is the exact request, and it does this every time" is. The proxy is what turns a click into evidence.

## Read first

- [`app/README.md`](../../app/README.md) — how the stack comes up and what listens where.
- Your proxy's "getting started" page (Burp or ZAP).

## Do it

Save your notes and captures in `my-work/p5-1-range.md`.

1. **Bring up the training edition.** Follow the "Try it" steps in [`app/README.md`](../../app/README.md): copy `.env.example` to `.env` with random values, then `docker compose up -d --build --wait`. Note the base URL of the API (its `API_PORT`, 8080 by default) and the web app.
2. **Make a real user.** Sign up, verify through Mailpit, set a password, and sign in. Then set up an authenticator app, because the money flows ask for a recent one. Keep the ids you get back: your organization id, a customer id, an invoice id.
3. **Create a second organization,** with its own owner. You'll need two tenants later to test whether one can see the other.
4. **Put the proxy in the middle.** Point your browser (use the proxy's bundled browser — it trusts the proxy's certificate and doesn't skip `localhost`) through the proxy, and set the target scope to the `localhost` ports from step 1 and nothing else. Browse the app so the proxy fills with traffic.
5. **Learn the two credentials.** Find, in your captured traffic, (a) the **session cookie** the web app sends and (b) a **Bearer token**. Write down the exact header for each. Confirm which routes take which.
6. **Replay one request.** Send a captured `GET` of your own data to the proxy's repeater. Change the organization id in the path to your *other* organization's id and send it. Record the status. (You're not hunting yet — you're proving your loop works.)
7. **Write down your setup:** base URLs, the two header shapes, your ids per tenant, and how you replay. This is the harness for tasks 3 and 4.

## Tips

- **Use the proxy's own browser.** A normal browser bypasses a proxy for `localhost` by default, and you'll wonder why nothing is captured.
- **Scope first, before you browse.** Otherwise your history fills with unrelated sites and the noise hides the signal.
- **The session cookie is `Secure`-only.** It rides `http://localhost` in this setup, but remember that in production it needs HTTPS.
- **A refused request can still change data.** Get into the habit now: after a request you expected to fail, read the thing it might have changed.
- **Down before up.** `docker compose down` wipes the data; always `down` first when you restart, or sign-in breaks. Save your captures before you do.

## Stuck? Learn it here

- [Burp Suite: getting started](https://portswigger.net/burp/documentation/desktop/getting-started), PortSwigger: the proxy, repeater and scope in ten minutes.
- [ZAP getting started](https://www.zaproxy.org/getting-started/), OWASP: the free alternative, same ideas.
- [Web Security Testing Guide — information gathering](https://owasp.org/www-project-web-security-testing-guide/stable/4-Web_Application_Security_Testing/01-Information_Gathering/), OWASP: how to map an app before you test it.
- [OWASP Juice Shop](https://owasp.org/www-project-juice-shop/): a safe, separate app to practise the proxy loop on if you want reps first.

## Done when

- [ ] The training stack answers on its base URL, and you can sign in.
- [ ] You have two organizations, each with an owner, and a customer and invoice in each.
- [ ] You can state the exact header for the cookie credential and the Bearer credential.
- [ ] You captured a request, changed one field, replayed it, and recorded the result.

## Ask for a review

Use the prompt in [working with an AI reviewer](../ai-reviewer.md) with this task part:

```text
The guide is learn/p5/task-1-set-up-the-range.md and my file is my-work/p5-1-range.md.
Look at my setup notes. Ask me: which requests in my app use the cookie and which use the
Bearer token, and what decides that? What have I NOT put in scope that I might need, or put
in scope that I shouldn't? Don't tell me what to test next.
```

## Model answer

There isn't one for your own machine's setup — the check is that your replay loop works. If the stack won't come up, the run notes in [`app/README.md`](../../app/README.md) covers the usual causes.
