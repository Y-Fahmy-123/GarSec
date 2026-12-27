// Calls to Keycloak's admin API, all through the safe client passed in. People
// sign in at Keycloak itself, never through this API, which holds no passwords.
import { OutboundError } from "../http/safe-client.js";

const DAY_SECONDS = 24 * 60 * 60;
const UUID = /\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;

function parse(response) {
  try {
    return JSON.parse(response.text);
  } catch {
    throw new OutboundError("unreadable_response");
  }
}

export function createKeycloak(config, http) {
  const { direct, sso } = config;

  // As a service account limited to users (and, in the duebird-sso realm,
  // providers), not Keycloak's own administrator.
  async function admin({ realm }) {
    const response = await http.request(`${config.url}/realms/${encodeURIComponent(realm)}/protocol/openid-connect/token`, {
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
    return async function send(method, path, body, { expect = [204] } = {}) {
      const answer = await http.request(`${config.url}/admin/realms/${encodeURIComponent(realm)}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body && { "content-type": "application/json" }) },
        body: body && JSON.stringify(body),
      });
      if (!expect.includes(answer.status)) throw new OutboundError("keycloak_refused");
      return answer;
    };
  }

  async function findUser(send, email) {
    const users = parse(await send("GET", `/users?exact=true&email=${encodeURIComponent(email)}`, undefined, { expect: [200] }));
    const user = users.find((entry) => entry.email?.toLowerCase() === email);
    if (!user) throw new OutboundError("user_not_found");
    return user;
  }

  // A client of ours, asking at a realm's own address for something that isn't administration.
  const openId = ({ realm, id, secret }, path, fields) => http.request(`${config.url}/realms/${encodeURIComponent(realm)}/protocol/openid-connect/${path}`, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: id, client_secret: secret, ...fields }).toString(),
  });

  return {
    // The last step of a sign-in with a browser: the code that came back, for tokens.
    async exchangeCode({ client, code, verifier, callback }) {
      const response = await openId(client, "token", { grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: callback });
      if (response.status !== 200) throw new OutboundError("code_refused");
      const { access_token: accessToken, refresh_token: refreshToken } = parse(response);
      if (typeof accessToken !== "string") throw new OutboundError("unreadable_response");
      return { accessToken, refreshToken };
    },

    // Ends that one session at Keycloak. One that is over already is fine.
    async endSession({ client, refreshToken }) {
      const { status } = await openId(client, "logout", { refresh_token: refreshToken ?? "" });
      if (status !== 204 && status !== 400) throw new OutboundError("keycloak_refused");
    },

    // Makes sure there is an account for this email, and never sets a password.
    // `verified`: the caller has just proved that they receive its mail. If
    // nobody had before, any password on it may be a stranger's and is removed
    // (T-IDN-28). Resolves to { subject, created }.
    async ensureAccount(email, { verified }) {
      const send = await admin(direct);
      const response = await send("POST", "/users", { username: email, email, enabled: true, emailVerified: verified },
        { expect: [201, 409] });
      if (response.status === 201) {
        const subject = UUID.exec(response.headers.location ?? "")?.[1];
        if (!subject) throw new OutboundError("unreadable_response");
        return { subject, created: true };
      }
      const user = await findUser(send, email);
      if (verified && !user.emailVerified) {
        const path = `/users/${encodeURIComponent(user.id)}`;
        const credentials = parse(await send("GET", `${path}/credentials`, undefined, { expect: [200] }));
        for (const { id } of credentials) await send("DELETE", `${path}/credentials/${encodeURIComponent(id)}`);
        await send("PUT", path, { ...user, emailVerified: true, requiredActions: [] });
      }
      return { subject: user.id, created: false };
    },

    // Keycloak emails a link for choosing a password, valid for 24 hours.
    async sendPasswordSetup(subject) {
      const send = await admin(direct);
      const query = new URLSearchParams({ lifespan: DAY_SECONDS, client_id: "duebird-spa", redirect_uri: `${config.appUrl}/` });
      await send("PUT", `/users/${encodeURIComponent(subject)}/execute-actions-email?${query}`, ["UPDATE_PASSWORD"], { expect: [200, 204] });
    },

    // Ends every session of the person's own account and of their accounts from
    // organizations' providers.
    async endSessions({ subject, ssoSubjects = [] }) {
      for (const [realm, subjects] of [[direct, subject ? [subject] : []], [sso, ssoSubjects]]) {
        if (subjects.length === 0) continue;
        const send = await admin(realm);
        for (const id of subjects) await send("POST", `/users/${encodeURIComponent(id)}/logout`, undefined, { expect: [204, 404] });
      }
    },

    // Saves an organization's provider in the duebird-sso realm. `keep` updates
    // it in place, so people keep their accounts. Without it the old provider is
    // deleted first, and nobody's old identity carries over.
    async saveProvider(alias, { providerId, config: settings, mappers }, { keep }) {
      const send = await admin(sso);
      const path = "/identity-provider/instances";
      const provider = {
        alias, providerId, enabled: true, trustEmail: false, storeToken: false, linkOnly: false,
        firstBrokerLoginFlowAlias: "sso-never-link",
        config: { ...settings, syncMode: "FORCE" },
      };
      if (keep) {
        const { status } = await send("PUT", `${path}/${encodeURIComponent(alias)}`, provider, { expect: [204, 404] });
        if (status === 204) return;
      } else {
        await send("DELETE", `${path}/${encodeURIComponent(alias)}`, undefined, { expect: [204, 404] });
      }
      await send("POST", path, provider, { expect: [201] });
      for (const mapper of mappers) {
        await send("POST", `${path}/${encodeURIComponent(alias)}/mappers`, { ...mapper, identityProviderAlias: alias }, { expect: [201] });
      }
    },
  };
}
