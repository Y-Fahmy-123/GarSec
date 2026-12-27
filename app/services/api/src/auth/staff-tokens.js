// Who may be staff: an account of the duebird-staff realm that signed in with a passkey
// just now. The API checks that itself, whatever the network lets through (SC-ADM-1.1,
// SC-ADM-1.2). These tokens are only ever read here, on the way to a session: no route
// takes one.
import { createVerifier, InvalidTokenError } from "./tokens.js";

export function createStaffTokenVerifier({ url, staff: { realm, issuer, audience, emailDomain } }, http) {
  return createVerifier({ url, audience, realms: [[{ realm, issuer }, readStaff]] }, http);

  function readStaff({ acr, email, name, preferred_username: username }) {
    // A passkey, or an authenticator-app MFA step, both of which the staff realm demands.
    if (acr !== "passkey" && acr !== "mfa") throw new InvalidTokenError("no_passkey");
    // Every staff account has an address here, so everyone with one is known to be staff
    // (backoffice.js).
    if (typeof email !== "string" || !email.toLowerCase().endsWith(`@${emailDomain}`)) throw new InvalidTokenError("not_a_staff_address");
    return { name: String(name || username).slice(0, 200), mfa: true };
  }
}
