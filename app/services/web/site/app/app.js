// The web app's shell (WEB-1): who is signed in, their organizations, and the latest
// invoices. The browser holds a session cookie that script can't read, and no token.
// Everything from the API is shown as text, never as HTML.
const $ = (id) => document.getElementById(id);
const say = (text) => { $("message").textContent = text; $("message").hidden = !text; };
const { api } = await (await fetch("/config.json")).json();
const call = (method, path) => fetch(api + path, { method, credentials: "include" });
const money = (amount, currency) => new Intl.NumberFormat("en", { style: "currency", currency }).format(amount / 100);

function row(cells) {
  const tr = document.createElement("tr");
  cells.forEach((text, i) => {
    const td = document.createElement("td");
    td.textContent = text;
    if (i === 3) td.className = "number";
    tr.append(td);
  });
  return tr;
}

function signedOut(text) {
  $("signed-in").hidden = true;
  $("signed-out").hidden = false;
  say(text);
}

async function showInvoices() {
  $("invoices").replaceChildren();
  const id = $("organization").value;
  const res = await call("GET", `/v1/orgs/${encodeURIComponent(id)}/invoices?limit=25`);
  if (res.status === 401) return signedOut("You've been signed out.");
  if (!res.ok) return say("The invoices can't be shown right now.");
  const invoices = await res.json();
  if ($("organization").value !== id) return undefined; // another one was chosen meanwhile
  $("invoices").replaceChildren(...invoices.map((invoice) => row([invoice.number, invoice.status, invoice.dueDate, money(invoice.total, invoice.currency)])));
  return say(invoices.length ? "" : "No invoices yet.");
}

async function show() {
  $("sign-in").href = `${api}/v1/auth/sign-in`;
  const failed = new URLSearchParams(location.search).get("signin") === "failed";
  if (failed) history.replaceState(null, "", "/");
  const res = await call("GET", "/v1/me");
  if (res.status === 401) return signedOut(failed ? "Signing in didn't work. Try again." : "You're not signed in.");
  if (!res.ok) return say("Duebird can't be reached right now. Try again in a minute.");
  const me = await res.json();
  $("who").textContent = me.email;
  $("organization").replaceChildren(...me.memberships.map(({ orgId, orgName, role }) => new Option(`${orgName} (${role})`, orgId)));
  $("signed-in").hidden = false;
  return me.memberships.length ? showInvoices() : say("You don't belong to an organization yet.");
}

$("organization").addEventListener("change", () => showInvoices().catch(() => say("The invoices can't be shown right now.")));
$("sign-out").addEventListener("click", async () => {
  const res = await call("POST", "/v1/auth/logout").catch(() => null);
  return res?.ok || res?.status === 401 ? signedOut("You've signed out.") : say("Signing out didn't work. Try again.");
});

show().catch(() => say("Duebird can't be reached right now. Try again in a minute."));
