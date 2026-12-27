// Where the end-to-end tests find each service. The defaults are app/compose.yaml.
// For a cluster, set the E2E_ variables: the public addresses that tokens and
// emails name, and "via" the address that reaches Keycloak from here.
import { randomBytes, randomInt } from "node:crypto";
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const env = process.env;
export const API = env.E2E_API_URL ?? `http://127.0.0.1:${env.API_PORT ?? 8080}`;
export const AUTH = env.E2E_AUTH_URL ?? `http://localhost:${env.KEYCLOAK_PORT ?? 8081}`;
export const APP = env.E2E_APP_URL ?? "http://localhost:5173";
export const MAILPIT = env.E2E_MAILPIT_URL ?? `http://127.0.0.1:${env.MAILPIT_PORT ?? 8025}`;
// Keycloak as Keycloak itself reaches it, for a realm that plays a provider.
export const AUTH_INTERNAL = "http://localhost:8080";
export const FAKE_GITHUB = env.E2E_FAKE_GITHUB_URL ?? "http://fake-github:8080";

export const FILES = env.E2E_FILES_URL ?? `http://localhost:${env.FILES_PORT ?? 8083}`;
export const PROVIDER = env.E2E_PROVIDER_URL ?? `http://localhost:${env.PAYMENT_PROVIDER_PORT ?? 8082}`;

const authVia = env.E2E_AUTH_VIA ?? AUTH;
export const via = (url) => (url.startsWith(AUTH) ? authVia + url.slice(AUTH.length) : url);

export const unique = randomBytes(4).toString("hex");
export const password = () => randomBytes(12).toString("hex");
// A client address, as the edge proxy would report it, so runs don't share limits.
export const address = () => `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;

export async function call(method, path, { body, token, ip } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: {
      ...(ip && { "x-forwarded-for": ip }),
      ...(body && { "content-type": "application/json" }), ...(token && { authorization: `Bearer ${token}` }),
    },
    body: body && JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, json: text ? JSON.parse(text) : undefined };
}

// Keycloak's administrator, to set the scene. The API never has this account.
export async function admin(method, path, body, { allow = [] } = {}) {
  const signIn = await fetch(via(`${AUTH}/realms/master/protocol/openid-connect/token`), {
    method: "POST",
    body: new URLSearchParams({ grant_type: "password", client_id: "admin-cli", username: "admin", password: env.KEYCLOAK_ADMIN_PASSWORD }),
  });
  const { access_token: token } = await signIn.json();
  const res = await fetch(via(`${AUTH}/admin/realms${path}`), {
    method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body && JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok && !allow.includes(res.status)) throw new Error(`${method} ${path} -> ${res.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : { location: res.headers.get("location") };
}

export const findUser = async (realm, email) =>
  (await admin("GET", `/${realm}/users?exact=true&email=${encodeURIComponent(email)}`))[0];

export async function createUser(realm, { email, password: value, emailVerified = true, ...rest }) {
  const { location } = await admin("POST", `/${realm}/users`, {
    username: email, email, emailVerified, enabled: true, ...rest,
    credentials: value ? [{ type: "password", value, temporary: false }] : [],
  });
  return location.split("/").at(-1);
}

export const inbox = async (email) =>
  (await (await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`)).json()).messages;

// Waits for the newest message to `email` whose text matches, and returns the match.
export async function mailed(email, pattern, { after = 0 } = {}) {
  for (let i = 0; i < 60; i += 1) {
    const messages = await inbox(email);
    if (messages.length > after) {
      const { Text } = await (await fetch(`${MAILPIT}/api/v1/message/${messages[0].ID}`)).json();
      const match = pattern.exec(Text);
      if (match) return match[1] ?? match[0];
    }
    await sleep(200);
  }
  throw new Error(`no matching email for ${email}`);
}

// Runs a program in one of the services of app/compose.yaml.
export const inService = (service, ...command) => execFileSync("docker", ["compose", "exec", "-T", service, ...command], {
  cwd: new URL("../../../../", import.meta.url), encoding: "utf8" }).trim();

// Runs SQL as the database's administrator, for what only an outside party could
// otherwise do, such as publishing a DNS record.
export function sql(statement) {
  const [command, ...args] = env.E2E_PSQL
    ? env.E2E_PSQL.split(" ")
    : ["docker", "compose", "exec", "-T", "postgres", "psql", "-U", "postgres", "-d", "duebird"];
  return execFileSync(command, [...args, "-At", "-v", "ON_ERROR_STOP=1", "-c", statement], {
    cwd: new URL("../../../../", import.meta.url), encoding: "utf8",
  }).trim();
}
