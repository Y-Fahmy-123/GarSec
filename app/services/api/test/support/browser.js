// A browser with its own cookies, as far as Keycloak's pages need one, and the
// ways of signing in that go through them.
import { createHash, createHmac, randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { address, admin, API, APP, AUTH, FAKE_GITHUB, inbox, mailed, via } from "./environment.js";

export const REDIRECT = `${APP}/callback`;
const decode = (html) => html.replaceAll("&amp;", "&").replaceAll("&#x2F;", "/").replaceAll("&quot;", '"');

export function claimsOf(token) {
  return JSON.parse(Buffer.from(token.split(".")[1], "base64url"));
}

export function createBrowser({ github } = {}) {
  const cookies = new Map();
  const from = address(); // as the edge would report it, so browsers don't share limits
  const cookiesFor = (url) => [...cookies.values()].filter(({ path }) => new URL(url).pathname.startsWith(path))
    .map(({ name, value }) => `${name}=${value}`).join("; ");

  // Follows redirects to a page ({ url, page }) or back to the app ({ url, code, error }).
  async function open(url, form) {
    for (let hop = 0; hop < 20; hop += 1) {
      const res = await fetch(via(url), {
        method: form ? "POST" : "GET", body: form && new URLSearchParams(form), redirect: "manual",
        headers: { cookie: cookiesFor(url), ...(new URL(url).port === new URL(API).port && { "x-forwarded-for": from }) },
      });
      for (const cookie of res.headers.getSetCookie()) {
        const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie);
        const path = /;\s*path=([^;]*)/i.exec(cookie)?.[1] || "/";
        // Each realm sets the same names on its own path.
        if (value && !/max-age=0/i.test(cookie)) cookies.set(`${path} ${name}`, { path, name, value });
        else cookies.delete(`${path} ${name}`);
      }
      const location = res.headers.get("location");
      if (!location) return { url, status: res.status, page: await res.text() };
      url = new URL(location, url).href;
      form = undefined;
      if (url.startsWith(APP)) {
        const params = new URL(url).searchParams;
        return { url, code: params.get("code"), error: params.get("error"), action: params.get("kc_action_status") };
      }
      if (url.startsWith(`${FAKE_GITHUB}/login/oauth/authorize`)) {
        // GitHub's own sign-in page. The code carries who signed in.
        const asked = new URL(url).searchParams;
        url = `${asked.get("redirect_uri")}?${new URLSearchParams({
          state: asked.get("state"), code: Buffer.from(JSON.stringify(github)).toString("base64url") })}`;
      }
    }
    throw new Error("too many redirects");
  }

  // Fills in the page's form, keeping its hidden fields.
  function submit({ url, page }, fields = {}) {
    // Pages for SAML's POST binding and the sign-in form both have one main form.
    const form = /<form[^>]*action="([^"]+)"[^>]*>([\s\S]*?)<\/form>/i.exec(page);
    if (!form) throw new Error(`no form on ${titleOf(page)}`);
    const hidden = [...form[2].matchAll(/<input[^>]*type="hidden"[^>]*>/gi)].map(([input]) => [
      /name="([^"]*)"/i.exec(input)?.[1], decode(/value="([^"]*)"/i.exec(input)?.[1] ?? "")]);
    return open(new URL(decode(form[1]), url).href, { ...Object.fromEntries(hidden.filter(([name]) => name)), ...fields });
  }

  let verifier;
  function start({ realm = "duebird", hint, acr, kcAction, prompt } = {}) {
    verifier = randomBytes(32).toString("base64url");
    return open(`${AUTH}/realms/${realm}/protocol/openid-connect/auth?${new URLSearchParams({
      client_id: "duebird-spa", response_type: "code", scope: "openid", redirect_uri: REDIRECT, state: "s",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
      ...(hint && { kc_idp_hint: hint }), ...(acr && { acr_values: acr }),
      ...(kcAction && { kc_action: kcAction }), ...(prompt && { prompt }),
    })}`);
  }

  // Trades the code for tokens. Passes a page Keycloak stopped at through.
  async function finish(result, realm = "duebird") {
    if (!result.code) return result;
    const res = await fetch(via(`${AUTH}/realms/${realm}/protocol/openid-connect/token`), {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "authorization_code", client_id: "duebird-spa", code: result.code, redirect_uri: REDIRECT, code_verifier: verifier,
      }),
    });
    const body = await res.json();
    if (res.status !== 200) throw new Error(`token endpoint: ${JSON.stringify(body)}`);
    return { ...result, token: body.access_token, refreshToken: body.refresh_token, expiresIn: body.expires_in };
  }

  // A request of the web app's script to the API, with this browser's cookies.
  async function call(method, path, body) {
    const res = await fetch(API + path, {
      method, redirect: "manual", headers: { cookie: cookiesFor(API + path), origin: APP, "x-forwarded-for": from, ...(body && { "content-type": "application/json" }) }, body: body && JSON.stringify(body) });
    for (const cookie of res.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie);
      if (value) cookies.set(`/ ${name}`, { path: "/", name, value }); else cookies.delete(`/ ${name}`);
    }
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : undefined };
  }
  const cookie = (name) => cookies.get(`/ ${name}`)?.value;

  return { open, submit, start, finish, call, cookie };
}

export const titleOf = (page = "") => /id="kc-page-title"[^>]*>([\s\S]*?)</.exec(page)?.[1].trim() || /<title>([\s\S]*?)</.exec(page)?.[1].trim();

// One authenticator app. Keycloak refuses a code it has seen, so each call uses
// the next 30-second step, which it accepts up to one step early.
export function authenticatorApp(secret) {
  let last = 0;
  return async function code() {
    const now = () => Math.floor(Date.now() / 30_000);
    const step = Math.max(now(), last + 1);
    while (step > now() + 1) await sleep(500);
    last = step;
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(step));
    const digest = createHmac("sha1", secret).update(counter).digest();
    const offset = digest.at(-1) & 15;
    return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
  };
}

// An account that already has an authenticator app. Resolves to the app.
export async function createUserWithApp(person) {
  const secret = randomBytes(10).toString("hex");
  await admin("POST", "/duebird/users", {
    username: person.email, email: person.email, emailVerified: true, enabled: true,
    credentials: [
      { type: "password", value: person.password, temporary: false },
      {
        type: "otp", secretData: JSON.stringify({ value: secret }),
        credentialData: JSON.stringify({ subType: "totp", period: 30, digits: 6, algorithm: "HmacSHA1" }),
      },
    ],
  });
  return authenticatorApp(secret);
}

export async function withPassword({ email, password }, { app, browser = createBrowser(), ...options } = {}) {
  let result = await browser.submit(await browser.start(options), { username: email, password });
  if (app && !result.code) result = await browser.submit(result, { otp: await app() });
  return browser.finish(result);
}

// Asks for a sign-in link. Resolves to the page shown and the browser that asked.
export async function requestLink(email, browser = createBrowser()) {
  const { url, page } = await browser.start();
  const link = /href="([^"]*login-actions\/reset-credentials[^"]*)"/.exec(page);
  const asked = await browser.submit(await browser.open(new URL(decode(link[1]), url).href), { username: email });
  return { browser, asked };
}

export async function withLink(email, { app } = {}) {
  const after = (await inbox(email)).length;
  const { browser } = await requestLink(email);
  const link = await mailed(email, /https?:\/\/\S+action-token\S+/, { after });
  let result = await browser.submit(await browser.open(link));
  if (app && !result.code) result = await browser.submit(result, { otp: await app() });
  return { ...await browser.finish(result), link };
}
