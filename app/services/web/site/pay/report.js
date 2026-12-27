// "This invoice is fake", from the link in every message (SC-INV-2.2). Opening the page
// reports nothing: a mail scanner opens it too.
const $ = (id) => document.getElementById(id);
const reportToken = /^#token=([\w-]{43,64})$/.exec(location.hash)?.[1];
const say = (text) => { $("message").textContent = text; $("message").hidden = false; };

if (!reportToken) {
  $("report").hidden = true;
  say("This link isn't complete. Open it again from the message you got.");
}
$("report").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("send").disabled = true;
  const reason = new FormData($("report")).get("reason");
  const res = await fetch("/v1/abuse-reports", {
    method: "POST", credentials: "omit", headers: { "content-type": "application/json" }, body: JSON.stringify({ reportToken, reason }) }).catch(() => null);
  $("send").disabled = false;
  if (res?.status === 202) {
    $("report").hidden = true;
    return say("Thank you. We'll look at it. Please don't pay the invoice in the meantime.");
  }
  return say(res?.status === 404 ? "This link doesn't belong to a message that we sent." : "The report couldn't be sent. Try again in a minute.");
});
