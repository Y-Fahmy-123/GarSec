// The staff page (ADR-008), served on the staff network's door only. It can do nothing that
// the API doesn't check for itself. Customers choose their organizations' names, so
// everything is shown as text, never as HTML (T-STF-16).
const $ = (id) => document.getElementById(id);
const say = (text) => { $("message").textContent = text; $("message").hidden = !text; };
const { api } = await (await fetch("/config.json")).json();
let chosen;

async function call(method, path, body) {
  const res = await fetch(`${api}/internal/admin${path}`, {
    method, credentials: "include", ...(body && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
  const answer = res.status === 204 ? null : await res.json();
  if (!res.ok) throw new Error(res.status === 401 ? "Sign in first." : answer.message);
  return answer;
}
const on = (id, event, work) => $(id).addEventListener(event, async (e) => {
  e.preventDefault();
  say("");
  await work().catch((error) => say(error.message));
});
const element = (name, text) => Object.assign(document.createElement(name), { textContent: text ?? "" });

async function choose(id) {
  const organization = await call("GET", `/orgs/${encodeURIComponent(id)}`);
  chosen = organization.id;
  $("name").textContent = organization.name;
  $("user").replaceChildren(...organization.users.map((user) => new Option(`${user.displayName} (${user.role})`, user.id)));
  $("view").hidden = false;
}

on("search", "submit", async () => {
  const found = await call("GET", `/orgs?q=${encodeURIComponent($("q").value)}`);
  $("view").hidden = true;
  $("found").replaceChildren(...found.map(({ id, name }) => {
    const button = Object.assign(element("button", name), { type: "button" });
    button.addEventListener("click", () => choose(id).catch((error) => say(error.message)));
    const item = element("li");
    item.append(button);
    return item;
  }));
  if (found.length === 0) say("Nothing found.");
});
on("view", "submit", async () => {
  await call("POST", `/orgs/${encodeURIComponent(chosen)}/impersonate`, { userId: $("user").value, reason: $("reason").value });
  location.assign("/"); // the app, as that person sees it
});
on("end", "click", async () => { await call("DELETE", "/impersonation"); say("Ended."); });
on("sign-out", "click", async () => { await call("POST", "/logout"); say("You've signed out."); });
on("jobs", "click", async () => {
  const jobs = await call("GET", "/jobs");
  $("list").replaceChildren(...jobs.map((job) => {
    const tr = element("tr");
    tr.append(...[job.job, job.status, job.attempts, job.error, job.requestedAt, job.id].map((text) => element("td", text)));
    return tr;
  }));
  if (jobs.length === 0) say("Nothing is waiting, and nothing failed in the last 7 days.");
});

$("sign-in").href = `${api}/internal/staff/sign-in`;
if (new URLSearchParams(location.search).get("signin") === "failed") say("Signing in didn't work. Staff need a passkey.");
