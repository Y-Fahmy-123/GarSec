// A stand-in for Keycloak over real HTTP: JWKS, the token endpoint, and the
// admin calls the API makes. Its refusals differ per reason, as Keycloak's do,
// so a test can prove the API hides the difference. test/e2e runs against the
// real one.
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

export const REALM = "duebird";
export const AUDIENCE = "duebird-api";

const read = async (req) => {
  let text = "";
  for await (const chunk of req) text += chunk;
  return text;
};

export async function startKeycloak() {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "realm-key", alg: "RS256", use: "sig" };
  const users = new Map(); // email -> { subject, password, enabled }
  const state = { failWith: null };
  let issuer;

  function sign({ claims = {}, key = privateKey, header = {}, expiresAt = "5m" } = {}) {
    return new SignJWT({ typ: "Bearer", iss: issuer, aud: AUDIENCE, ...claims })
      .setProtectedHeader({ alg: "RS256", kid: "realm-key", ...header })
      .setIssuedAt().setExpirationTime(expiresAt).sign(key);
  }

  async function answer(req) {
    if (state.failWith) return [state.failWith, { error: "server_error", error_description: "at com.keycloak.Db:42" }];
    const { pathname } = new URL(req.url, "http://localhost");
    if (pathname === `/realms/${REALM}/protocol/openid-connect/certs`) return [200, { keys: [jwk] }];

    if (pathname === `/realms/${REALM}/protocol/openid-connect/token`) {
      const form = new URLSearchParams(await read(req));
      if (form.get("client_secret") !== "test") return [401, { error: "invalid_client" }];
      if (form.get("grant_type") === "client_credentials") return [200, { access_token: "admin" }];
      const user = users.get(form.get("username"));
      if (!user) return [401, { error: "invalid_grant", error_description: "User not found" }];
      if (!user.enabled) return [400, { error: "invalid_grant", error_description: "Account disabled" }];
      if (user.password !== form.get("password")) {
        return [401, { error: "invalid_grant", error_description: "Invalid user credentials" }];
      }
      return [200, { access_token: await sign({ claims: { sub: user.subject } }), expires_in: 300 }];
    }

    const usersPath = `/admin/realms/${REALM}/users`;
    if (pathname.startsWith(usersPath)) {
      if (req.headers.authorization !== "Bearer admin") return [401, {}];
      if (req.method === "DELETE") {
        const subject = pathname.slice(usersPath.length + 1);
        for (const [email, user] of users) if (user.subject === subject) users.delete(email);
        return [204];
      }
      const { email, credentials } = JSON.parse(await read(req));
      if (users.has(email)) return [409, { errorMessage: "User exists with same email" }];
      const subject = randomUUID();
      users.set(email, { subject, password: credentials[0].value, enabled: true });
      return [201, undefined, { location: `${issuer.replace("/realms", "/admin/realms")}/users/${subject}` }];
    }
    return [404, {}];
  }

  const server = createServer(async (req, res) => {
    const [status, body, headers] = await answer(req);
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(body && JSON.stringify(body));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  issuer = `${url}/realms/${REALM}`;

  return {
    config: {
      url, realm: REALM, issuer, audience: AUDIENCE,
      clientId: "duebird-login", clientSecret: "test",
      adminClientId: "duebird-provisioner", adminClientSecret: "test",
    },
    issuer, publicKey, sign, state, users,
    close: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }),
  };
}
