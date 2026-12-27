// The payer's page (PAY-1). The token is in the part of the address after the #, which the
// browser sends to nobody, and the page passes it on to Duebird's API only. Everything that
// a business typed is shown as text, never as HTML.
const $ = (id) => document.getElementById(id);
const token = /^#token=([\w-]{43,64})$/.exec(location.hash)?.[1];
const api = (method, path = "") => fetch(`/v1/pay/${token}${path}`, { method, credentials: "omit", referrerPolicy: "no-referrer", redirect: "manual" });
const say = (text) => { $("message").textContent = text; $("message").hidden = !text; };
const money = (amount, currency) => new Intl.NumberFormat("en", { style: "currency", currency }).format(amount / 100);

function row(cells) {
  const tr = document.createElement("tr");
  cells.forEach((text, i) => {
    const td = document.createElement("td");
    td.textContent = text;
    if (i > 0) td.className = "number";
    tr.append(td);
  });
  return tr;
}

async function show() {
  if (!token) return say("This link isn't complete. Open it again from the message you got.");
  const res = await api("GET");
  if (res.status === 404) return say("There is nothing to pay here. The invoice was paid or withdrawn, or the link is wrong.");
  if (!res.ok) return say("Duebird can't show this invoice right now. Try again in a minute.");
  const invoice = await res.json();
  $("title").textContent = `Invoice ${invoice.number}`;
  $("from").textContent = invoice.organizationName;
  $("due").textContent = invoice.dueDate;
  $("amount").textContent = money(invoice.amountDue, invoice.currency);
  $("lines").replaceChildren(...invoice.lineItems.map((item) => row([item.description, item.quantity, money(item.unitAmount, invoice.currency)])));
  $("pay").disabled = invoice.amountDue === 0;
  $("invoice").hidden = false;
  return say("");
}

$("pay").addEventListener("click", async () => {
  $("pay").disabled = true;
  const res = await api("POST", "/checkout").catch(() => null);
  const body = await res?.json().catch(() => null);
  // The API only gives out the payment provider's address. This keeps out anything that
  // isn't a web address at all.
  if (res?.ok && /^https?:\/\//.test(body?.redirectUrl)) return location.assign(body.redirectUrl);
  $("pay").disabled = false;
  return say(res?.status === 409 && body?.message ? body.message : "The payment couldn't be started. Try again in a minute.");
});

// The API answers with a redirect to the file, or asks to come back while it's made. A
// hidden visit to it would tell nothing, so the page looks first.
$("pdf").addEventListener("click", async () => {
  $("pdf").disabled = true;
  say("The PDF is being made…");
  for (let i = 0; i < 20; i += 1) {
    const res = await api("GET", "/pdf").catch(() => null);
    if (res?.type === "opaqueredirect") {
      say("");
      $("pdf").disabled = false;
      return location.assign(`/v1/pay/${token}/pdf`);
    }
    if (res?.status !== 202) break;
    await new Promise((resolve) => { setTimeout(resolve, 2_000); });
  }
  $("pdf").disabled = false;
  return say("The PDF isn't ready. Try again in a minute.");
});

show().catch(() => say("Duebird can't be reached right now. Try again in a minute."));
