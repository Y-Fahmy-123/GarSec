// Creates an organization and its first owner across two systems: the account in
// Keycloak, then the organization and user rows in PostgreSQL.
import { badRequest } from "../errors.js";
import { describeError } from "../log.js";

export function createOrganizationService({ database, keycloak, log }) {
  return async function createOrganization({ organizationName, email, displayName, password }, requestId) {
    const normalizedEmail = email.toLowerCase();
    const account = await keycloak.createUser({ email: normalizedEmail, password });
    if (account.rejected === "invalid") throw badRequest();
    if (account.rejected === "exists") {
      // The caller gets the same answer as for a new email (SC-ORG-1.1).
      log("org.create_refused", { requestId, reason: "account_exists" });
      return;
    }

    try {
      await database.createOrganization({
        name: organizationName,
        owner: { keycloakSubject: account.subject, email: normalizedEmail, displayName },
      });
    } catch (error) {
      // Without an organization the account is useless and blocks the email.
      await keycloak.deleteUser(account.subject).catch((cleanupError) =>
        log("org.orphaned_account", { requestId, subject: account.subject, ...describeError(cleanupError) }));
      throw error;
    }
    log("org.created", { requestId, subject: account.subject });

    // Not awaited: waiting for the mail server, or failing with it, would tell
    // the caller that the email is new. If this is lost, Keycloak sends another
    // message when the owner first tries to sign in.
    keycloak.sendVerificationEmail(account.subject).then(
      () => log("org.verification_sent", { requestId, subject: account.subject }),
      (error) => log("org.verification_failed", { requestId, subject: account.subject, ...describeError(error) }));
  };
}
