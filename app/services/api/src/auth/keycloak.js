// Calls to Keycloak's admin API, all through the safe client passed in. People
// sign in at Keycloak itself (authorization code flow), never through this API.
import { OutboundError } from "../http/safe-client.js";

const VERIFICATION_LIFETIME_SECONDS = 24 * 60 * 60; // SC-ORG-1.2
const UUID = /\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;

function parse(response) {
  try {
    return JSON.parse(response.text);
  } catch {
    throw new OutboundError("unreadable_response");
  }
}

export function createKeycloak(config, http) {
  const tokenUrl = `${config.url}/realms/${encodeURIComponent(config.realm)}/protocol/openid-connect/token`;
  const usersUrl = `${config.url}/admin/realms/${encodeURIComponent(config.realm)}/users`;

  async function adminHeaders() {
    // A service account limited to managing users in this realm, not
    // Keycloak's own administrator.
    const response = await http.request(tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: config.adminClientId,
        client_secret: config.adminClientSecret,
      }).toString(),
    });
    const token = response.status === 200 && parse(response).access_token;
    if (!token) throw new OutboundError("admin_sign_in_failed");
    return { authorization: `Bearer ${token}` };
  }

  return {
    // The account can't sign in until its email is verified.
    // Resolves to { subject }, or { rejected: "exists" | "invalid" }.
    async createUser({ email, password }) {
      const headers = await adminHeaders();
      const response = await http.request(usersUrl, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          username: email,
          email,
          enabled: true,
          emailVerified: false,
          requiredActions: ["VERIFY_EMAIL"],
          credentials: [{ type: "password", value: password, temporary: false }],
        }),
      });
      if (response.status === 409) return { rejected: "exists" };
      if (response.status === 400) return { rejected: "invalid" };
      const subject = response.status === 201 && UUID.exec(response.headers.location ?? "")?.[1];
      if (!subject) throw new OutboundError("create_user_failed");
      return { subject };
    },

    async sendVerificationEmail(subject) {
      const response = await http.request(
        `${usersUrl}/${encodeURIComponent(subject)}/send-verify-email?lifespan=${VERIFICATION_LIFETIME_SECONDS}`,
        { method: "PUT", headers: await adminHeaders() });
      if (response.status !== 204) throw new OutboundError("verification_email_failed");
    },

    async deleteUser(subject) {
      const response = await http.request(`${usersUrl}/${encodeURIComponent(subject)}`, {
        method: "DELETE",
        headers: await adminHeaders(),
      });
      if (response.status !== 204 && response.status !== 404) throw new OutboundError("delete_user_failed");
    },
  };
}
