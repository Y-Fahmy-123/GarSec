// A stand-in for Keycloak over real HTTP: each realm's keys and the admin calls
// the API makes. test/e2e runs against the real one.
import { createServer } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

export const AUDIENCE = "duebird-api";
export const seconds = (offset = 0) => Math.floor(Date.now() / 1000) + offset;

const read = async (req) => {
  let text = "";
  for await (const chunk of req) text += chunk;
  return text;
};

export async function startKeycloak() {
  const realms = {};
  for (const name of ["duebird", "duebird-sso", "duebird-staff"]) {
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    realms[name] = { publicKey, privateKey, jwk: { ...(await exportJWK(publicKey)), kid: `${name}-key`, alg: "RS256", use: "sig" } };
  }
  const users = new Map(); // email -> { subject, emailVerified, credentials, mailed }
  const providers = new Map(); // alias -> { ...provider, mappers }
  const signedOut = []; // [realm, subject]
  const codes = new Map(); // code -> { realm, client, challenge, redirectUri, token }
  const ended = []; // refresh tokens
  const state = { failWith: null, mailFails: false };
  let url;
  const issuerOf = (realm) => `${url}/realms/${realm}`;

  function sign({ realm = "duebird", claims = {}, key, header = {}, expiresAt = "5m" } = {}) {
    return new SignJWT({ typ: "Bearer", iss: issuerOf(realm), aud: AUDIENCE, email_verified: true, auth_time: seconds(), acr: "password", ...claims })
      .setProtectedHeader({ alg: "RS256", kid: `${realm}-key`, ...header })
      .setIssuedAt().setExpirationTime(expiresAt).sign(key ?? realms[realm]?.privateKey ?? realms.duebird.privateKey);
  }

  const describe = ([email, user]) => ({ id: user.subject, username: email, email, emailVerified: user.emailVerified, enabled: true });
  const bySubject = (subject) => [...users].find(([, user]) => user.subject === subject);

  async function answerAdmin(req, realm, path, query) {
    if (req.headers.authorization !== `Bearer admin-${realm}`) return [401, {}];
    const body = ["POST", "PUT"].includes(req.method) ? JSON.parse(await read(req) || "null") : undefined;
    const [, kind, id, action, extra] = path.split("/");
    if (kind === "users" && action === "logout") return signedOut.push([realm, id]), [204];
    if (kind === "users" && realm === "duebird") {
      if (req.method === "POST") {
        if (users.has(body.email)) return [409, { errorMessage: "User exists with same email" }];
        const subject = randomUUID();
        users.set(body.email, { subject, emailVerified: body.emailVerified, credentials: body.credentials ?? [], mailed: null });
        return [201, undefined, { location: `${url}/admin/realms/${realm}/users/${subject}` }];
      }
      if (!id) return [200, [...users].filter(([email]) => email === query.get("email")).map(describe)];
      const user = bySubject(id)?.[1];
      if (!user) return [404, {}];
      if (action === "credentials" && req.method === "GET") return [200, user.credentials.map((_, index) => ({ id: `c${index}`, type: "password" }))];
      if (action === "credentials") return user.credentials.splice(Number(extra.slice(1)), 1), [204];
      if (action === "execute-actions-email") {
        if (state.mailFails) return [500, { errorMessage: "Failed to send execute actions email" }];
        user.mailed = { actions: body, lifespan: query.get("lifespan") };
        return [204];
      }
      if (req.method === "PUT") return user.emailVerified = body.emailVerified, [204];
    }
    if (kind === "identity-provider" && realm === "duebird-sso") {
      const [, , , alias, mappers] = path.split("/");
      if (mappers) return providers.get(alias).mappers.push(body), [201];
      if (req.method === "POST") return providers.set(body.alias, { ...body, mappers: [] }), [201];
      if (!providers.has(alias)) return [404, {}];
      if (req.method === "DELETE") return providers.delete(alias), [204];
      return providers.set(alias, { ...body, mappers: providers.get(alias).mappers }), [204];
    }
    return [404, {}];
  }

  async function answer(req) {
    if (state.failWith) return [state.failWith, { error: "server_error", error_description: "at com.keycloak.Db:42" }];
    const { pathname, searchParams } = new URL(req.url, "http://localhost");
    const [, realm, path] = /^(?:\/admin)?\/realms\/([^/]+)(.*)$/.exec(pathname) ?? [];
    if (!realms[realm]) return [404, {}];
    if (pathname.startsWith("/admin/")) return answerAdmin(req, realm, path, searchParams);
    if (path === "/protocol/openid-connect/certs") return [200, { keys: [realms[realm].jwk] }];
    if (path === "/protocol/openid-connect/token") {
      const form = new URLSearchParams(await read(req));
      if (form.get("client_secret") !== "test") return [401, { error: "invalid_client" }];
      if (form.get("grant_type") === "authorization_code") {
        const code = codes.get(form.get("code"));
        codes.delete(form.get("code"));
        const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
        const fits = code && code.realm === realm && code.client === form.get("client_id") && code.challenge === challenge && code.redirectUri === form.get("redirect_uri");
        return fits ? [200, { access_token: code.token, refresh_token: `refresh-${form.get("code")}` }] : [400, { error: "invalid_grant" }];
      }
      if (form.get("grant_type") === "client_credentials") return [200, { access_token: `admin-${realm}` }];
      return [400, { error: "unauthorized_client" }];
    }
    if (path === "/protocol/openid-connect/logout") return ended.push(new URLSearchParams(await read(req)).get("refresh_token")), [204];
    return [404, {}];
  }

  // The person at the browser: takes the address that the API sent them to, signs in, and
  // gets the address to go back to.
  function approve(location, token) {
    const asked = new URL(location);
    const code = randomUUID();
    const realm = /\/realms\/([^/]+)/.exec(asked.pathname)[1];
    codes.set(code, { realm, client: asked.searchParams.get("client_id"), challenge: asked.searchParams.get("code_challenge"), redirectUri: asked.searchParams.get("redirect_uri"), token });
    return `${asked.searchParams.get("redirect_uri")}?${new URLSearchParams({ state: asked.searchParams.get("state"), session_state: "x", iss: issuerOf(realm), code })}`;
  }

  const server = createServer(async (req, res) => {
    const [status, body, headers] = await answer(req);
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(body && JSON.stringify(body));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${server.address().port}`;

  return {
    config: {
      url, audience: AUDIENCE, appUrl: "https://app.test",
      direct: { realm: "duebird", issuer: issuerOf("duebird") }, sso: { realm: "duebird-sso", issuer: issuerOf("duebird-sso") },
      staff: { realm: "duebird-staff", issuer: issuerOf("duebird-staff"), audience: "duebird-admin", emailDomain: "duebird.test" },
      adminClientId: "duebird-provisioner", adminClientSecret: "test",
    },
    issuer: issuerOf("duebird"), publicKey: realms.duebird.publicKey, sign, approve, state, users, providers, signedOut, ended,
    close: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }),
  };
}
