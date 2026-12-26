// Calls to Keycloak's token endpoint and admin API. Every call goes through the
// safe client passed in.
import { OutboundError } from "../http/safe-client.js";

const FORM = { "content-type": "application/x-www-form-urlencoded" };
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

  const requestToken = (params) =>
    http.request(tokenUrl, { method: "POST", headers: FORM, body: new URLSearchParams(params).toString() });

  async function adminHeaders() {
    // A service account limited to managing users in this realm, not
    // Keycloak's own administrator.
    const response = await requestToken({
      grant_type: "client_credentials",
      client_id: config.adminClientId,
      client_secret: config.adminClientSecret,
    });
    const token = response.status === 200 && parse(response).access_token;
    if (!token) throw new OutboundError("admin_sign_in_failed");
    return { authorization: `Bearer ${token}` };
  }

  return {
    // Resolves to a token, or null when Keycloak refuses the credentials.
    // Keycloak words its refusals differently (disabled, locked, unknown), so
    // the reason is dropped here and can't reach a caller.
    async passwordGrant({ email, password }) {
      const response = await requestToken({
        grant_type: "password",
        client_id: config.clientId,
        client_secret: config.clientSecret,
        scope: "openid",
        username: email,
        password,
      });
      const body = parse(response);
      if (response.status === 200 && body.access_token) {
        return { accessToken: body.access_token, expiresIn: body.expires_in };
      }
      if (body.error === "invalid_grant") return null;
      throw new OutboundError("token_request_failed");
    },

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
          credentials: [{ type: "password", value: password, temporary: false }],
        }),
      });
      if (response.status === 409) return { rejected: "exists" };
      if (response.status === 400) return { rejected: "invalid" };
      const subject = response.status === 201 && UUID.exec(response.headers.location ?? "")?.[1];
      if (!subject) throw new OutboundError("create_user_failed");
      return { subject };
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
