// The API wired as in src/index.js, on a test database and a stand-in Keycloak,
// with two organizations: Nile Design (A) and Delta Foods (B).
import { createApp } from "../../src/app.js";
import { createKeycloak } from "../../src/auth/keycloak.js";
import { createTokenVerifier } from "../../src/auth/tokens.js";
import { createSafeClient } from "../../src/http/safe-client.js";
import { startDatabase } from "./database.js";
import { startKeycloak } from "./keycloak.js";

export const nile = {
  organizationName: "Nile Design", email: "owner@nile.test", displayName: "Nile Owner", password: "PLACEHOLDER-nile-1",
};
export const delta = {
  organizationName: "Delta Foods", email: "owner@delta.test", displayName: "Delta Owner", password: "PLACEHOLDER-delta-1",
};

export async function startWorld({ wrapDatabase = (database) => database } = {}) {
  const [db, keycloak] = await Promise.all([startDatabase(), startKeycloak()]);
  const http = createSafeClient({ allowedOrigins: [keycloak.config.url], internal: true });
  const logs = [];
  const app = createApp({
    database: wrapDatabase(db.database),
    keycloak: createKeycloak(keycloak.config, http),
    verifyToken: createTokenVerifier(keycloak.config, http),
    log: (event, fields) => logs.push({ event, ...fields }),
  });
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;

  async function call(method, path, { body, token, headers = {} } = {}) {
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(body !== undefined && { "content-type": "application/json" }),
        ...(token && { authorization: `Bearer ${token}` }),
        ...headers,
      },
      body: body === undefined || typeof body === "string" ? body : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, text, json: text ? JSON.parse(text) : undefined };
  }

  return {
    app, db, keycloak, logs, call,
    signUp: (org) => call("POST", "/v1/organizations", { body: org }),
    async signIn({ email, password }) {
      return (await call("POST", "/v1/auth/login", { body: { email, password } })).json.access_token;
    },
    async close() {
      await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
      await http.close();
      await Promise.all([keycloak.close(), db.close()]);
    },
  };
}
