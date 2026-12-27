// The only way this service sends email. Plain text, so nothing a customer
// typed can become markup or a disguised link.
import { lookup } from "node:dns/promises";
import nodemailer from "nodemailer";

export function createMailer({ host, port, from, appUrl }) {
  async function send(to, subject, lines) {
    // Nodemailer asks DNS itself, without the search domains that make a short
    // name such as `mailpit` work in Kubernetes. The system's resolver uses them.
    const { address } = await lookup(host);
    const transport = nodemailer.createTransport({
      host: address, port, secure: false, tls: { servername: host }, disableFileAccess: true, disableUrlAccess: true,
      connectionTimeout: 3_000, greetingTimeout: 3_000, socketTimeout: 10_000,
    });
    await transport.sendMail({ from, to: { name: "", address: to }, subject, text: `${lines.join("\n\n")}\n` });
  }
  // After the #, the token stays in the browser and out of every log (SC-X.16).
  const link = (path, token) => `${appUrl}${path}#token=${token}`;

  return {
    signup: ({ email, token }) => send(email, "Verify your email to start using Duebird", [
      "Someone signed up for Duebird with this email address.",
      `To verify it and create your organization, open this link within 24 hours:\n${link("/signup/verify", token)}`,
      "If this wasn't you, ignore this message. Nothing has been created.",
    ]),
    invite: ({ email, token, organizationName, role }) => send(email, "You're invited to an organization on Duebird", [
      `You're invited to join this organization on Duebird, as ${role}:\n${organizationName}`,
      `Sign in with this email address, then accept within 7 days:\n${link("/invites/accept", token)}`,
      "No password yet? Choose \"Email me a sign-in link\" on the sign-in page.",
      "If you don't know this organization, ignore this message.",
    ]),
    // SC-AUTH-3.5: owners hear about changes to who can get in.
    ownerNotice: ({ email, organizationName, change }) => send(email, "Security change in your Duebird organization", [
      `${change}\nOrganization: ${organizationName}`,
      "If you didn't expect this, check your organization's members and sign-in settings.",
    ]),
    // SC-RFD-1.4, and the daily limits on money: owners hear about those too.
    moneyNotice: ({ email, organizationName, change }) => send(email, "Refunds and credit notes in your Duebird organization", [
      `${change}\nOrganization: ${organizationName}`,
      "If you didn't expect this, check your organization's members and API keys now.",
    ]),
  };
}
