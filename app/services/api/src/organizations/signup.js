// Two-step signup (ORG-1). Until the emailed token comes back there is no
// account and no organization, so nobody can reserve someone else's address or
// wait behind it with a password (SC-ORG-1.2, T-IDN-28).
import { notFound } from "../errors.js";
import { describeError } from "../log.js";
import { hashToken, newToken } from "../random.js";

const LIFETIME_SECONDS = 24 * 60 * 60;

export function createSignup({ database, keycloak, mailer, log }) {
  return {
    // The same work for every email, so the time says nothing either (SC-ORG-1.1).
    async request({ email, organizationName, referralCode }, requestId) {
      const token = newToken();
      const address = email.toLowerCase();
      await database.startSignup({
        tokenHash: hashToken(token), email: address, organizationName, referralCode, lifetimeSeconds: LIFETIME_SECONDS,
      });
      log("org.signup_requested", { requestId });
      // Not awaited: the answer doesn't wait for the mail server.
      mailer.signup({ email: address, token }).then(
        () => log("org.signup_mail_sent", { requestId }),
        (error) => log("org.signup_mail_failed", { requestId, ...describeError(error) }));
    },

    // Whoever has the token receives mail at that address. If it already has an
    // account, the new organization is added to it.
    async verify({ token }, requestId) {
      const tokenHash = hashToken(token);
      const email = await database.findSignup(tokenHash);
      if (!email) throw notFound();
      const account = await keycloak.ensureAccount(email, { verified: true });
      const organization = await database.createOrganization({
        tokenHash, owner: { keycloakSubject: account.subject, email, displayName: nameFrom(email) },
      });
      if (!organization) throw notFound();
      log("org.created", { requestId, organizationId: organization.publicId, subject: account.subject });
      if (account.created) {
        keycloak.sendPasswordSetup(account.subject).then(
          () => log("org.password_mail_sent", { requestId, subject: account.subject }),
          // Not fatal: the person can sign in with an emailed link.
          (error) => log("org.password_mail_failed", { requestId, subject: account.subject, ...describeError(error) }));
      }
      return organization;
    },
  };
}

// The contract has no name at signup or on an invite.
export const nameFrom = (email) => email.slice(0, email.lastIndexOf("@"));
