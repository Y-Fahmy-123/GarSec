// How people sign in at the real Keycloak: by emailed link, through Google or
// GitHub, with a one-time code, and through an organization's own provider.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { authenticatorApp, claimsOf, createBrowser, createUserWithApp, requestLink, titleOf, withLink, withPassword } from "../support/browser.js";
import { admin, AUTH, AUTH_INTERNAL, createUser, FAKE_GITHUB, findUser, inbox, mailed, password, unique } from "../support/environment.js";

const email = (name) => `${name}-${unique}@example.test`;
// A realm on the same Keycloak plays the outside providers: whoever runs it can
// give anyone any email address. "google" stands for Google's OpenID Connect.
const PROVIDER = `e2e-provider-${unique}`;
const google = `e2e-google-${unique}`;
const [orgA, orgB] = [`e2e-a-${unique}`, `e2e-b-${unique}`];
const oidc = {
  clientId: "duebird", clientSecret: "test", clientAuthMethod: "client_secret_post", defaultScope: "openid email profile",
  issuer: `${AUTH}/realms/${PROVIDER}`, authorizationUrl: `${AUTH}/realms/${PROVIDER}/protocol/openid-connect/auth`,
  tokenUrl: `${AUTH_INTERNAL}/realms/${PROVIDER}/protocol/openid-connect/token`,
  jwksUrl: `${AUTH_INTERNAL}/realms/${PROVIDER}/protocol/openid-connect/certs`, useJwksUrl: "true", validateSignature: "true", disableUserInfo: "true",
};
let githubBefore;

before(async () => {
  await admin("POST", "", { realm: PROVIDER, enabled: true, sslRequired: "none" });
  await admin("POST", `/${PROVIDER}/clients`, { clientId: "duebird", secret: "test", redirectUris: [`${AUTH}/*`], standardFlowEnabled: true });
  await admin("POST", "/duebird/identity-provider/instances", {
    alias: google, providerId: "oidc", enabled: true, trustEmail: true,
    firstBrokerLoginFlowAlias: "duebird-social-first", postBrokerLoginFlowAlias: "duebird-social-after", config: oidc,
  });
  for (const alias of [orgA, orgB]) {
    await admin("POST", "/duebird-sso/identity-provider/instances", {
      alias, providerId: "oidc", enabled: true, trustEmail: false, firstBrokerLoginFlowAlias: "sso-never-link", config: { ...oidc, syncMode: "FORCE" },
    });
    await admin("POST", `/duebird-sso/identity-provider/instances/${alias}/mappers`, {
      name: "username", identityProviderAlias: alias, identityProviderMapper: "oidc-username-idp-mapper",
      config: { syncMode: "INHERIT", template: "${ALIAS}.${CLAIM.sub}", target: "LOCAL" },
    });
  }
  githubBefore = await admin("GET", "/duebird/identity-provider/instances/github");
  await admin("PUT", "/duebird/identity-provider/instances/github", {
    ...githubBefore, enabled: true, config: { ...githubBefore.config, clientSecret: "test", baseUrl: FAKE_GITHUB, apiUrl: FAKE_GITHUB },
  });
});
after(async () => {
  // Keycloak wants the secret again when an address changes. This is the realm file's.
  if (githubBefore) await admin("PUT", "/duebird/identity-provider/instances/github", { ...githubBefore, config: { ...githubBefore.config, clientSecret: "not-configured", baseUrl: "", apiUrl: "", emailUrl: "" } });
  for (const alias of [orgA, orgB]) await admin("DELETE", `/duebird-sso/identity-provider/instances/${alias}`, undefined, { allow: [404] });
  await admin("DELETE", `/duebird/identity-provider/instances/${google}`, undefined, { allow: [404] });
  await admin("DELETE", `/${PROVIDER}`, undefined, { allow: [404] });
});

async function throughProvider(alias, person, { realm = "duebird", browser = createBrowser(), ...options } = {}) {
  const page = await browser.start({ realm, hint: alias, ...options });
  return browser.finish(await browser.submit(page, { username: person.email, password: person.password }), realm);
}
const atProvider = async (person) => { await createUser(PROVIDER, { firstName: "F", lastName: "L", ...person }); return person; };

test("a sign-in link shows the account, waits for a click, and works once (TC-AUTH-2.1, TC-AUTH-2.4)", async () => {
  const person = email("link");
  await createUser("duebird", { email: person });
  const { asked } = await requestLink(person);
  const link = await mailed(person, /https?:\/\/\S+action-token\S+/);

  // A mail scanner loads the page, five times, with no cookies.
  for (let i = 0; i < 5; i += 1) {
    const { page } = await createBrowser().open(link);
    assert.match(page, /duebird-confirm-sign-in/);
    assert.ok(page.includes(`l***@example.test`) && !page.includes(person));
  }
  const browser = createBrowser();
  const clicked = await browser.submit(await browser.open(link));
  assert.doesNotMatch(clicked.page ?? "", /duebird-confirm-sign-in|expired|invalid/i);
  const reused = await createBrowser().open(link);
  assert.doesNotMatch(reused.page, /duebird-confirm-sign-in/);

  // TC-AUTH-2.3: an unknown email gets the same page and no message.
  const unknown = await requestLink(email("nobody"));
  const text = ({ page }) => page.slice(page.indexOf("kc-page-title")).replace(/<script[\s\S]*?<\/script>/g, "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
  assert.equal(text(unknown.asked), text(asked));
  assert.equal((await inbox(email("nobody"))).length, 0);
});

test("a sign-in link signs in, and only 5 an hour are sent to one account", async () => {
  const person = email("limit");
  await createUser("duebird", { email: person });
  const { token, link } = await withLink(person);
  const claims = claimsOf(token);
  assert.equal(claims.email, person);
  assert.equal(claims.email_verified, true);
  assert.notEqual(claims.acr, "mfa");
  const expires = JSON.parse(Buffer.from(new URL(link).searchParams.get("key").split(".")[1], "base64url"));
  assert.ok(expires.exp - expires.iat <= 900);
  for (let i = 0; i < 6; i += 1) {
    const { asked } = await requestLink(person);
    assert.match(asked.page, /sign-in link is on its way/);
  }
  await mailed(person, /action-token/, { after: 4 });
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  assert.equal((await inbox(person)).length, 5);
});

test("a stranger's password doesn't survive the owner proving their email (T-IDN-28)", async () => {
  for (const prove of [
    (victim) => withLink(victim),
    async (victim) => throughProvider(google, await atProvider({ email: victim, password: password() })),
  ]) {
    const victim = { email: email(`squat${Math.random().toString(36).slice(2, 7)}`), password: password() };
    await createUser("duebird", { ...victim, emailVerified: false });
    assert.ok((await prove(victim.email)).token, "the owner gets in");
    const stranger = await withPassword(victim);
    assert.equal(stranger.token, undefined);
    assert.match(stranger.page, /invalid/i);
  }
});

test("Google: linked to an existing account only when it has verified the email", async () => {
  const victim = { email: email("victim"), password: password() };
  const subject = await createUser("duebird", victim);

  const attacker = await atProvider({ email: victim.email, password: password(), emailVerified: false });
  const refused = await throughProvider(google, attacker);
  assert.equal(refused.token, undefined);
  assert.match(refused.page, /isn&#39;t verified|isn't verified/);
  assert.deepEqual(await admin("GET", `/duebird/users/${subject}/federated-identity`), []);
  assert.ok((await withPassword(victim)).token, "the victim's own sign-in still works");

  // The same address, now verified: linked, to the same account.
  const { id } = await findUser(PROVIDER, victim.email);
  await admin("PUT", `/${PROVIDER}/users/${id}`, { ...(await findUser(PROVIDER, victim.email)), emailVerified: true });
  assert.equal(claimsOf((await throughProvider(google, attacker)).token).sub, subject);
});

test("Google: an unverified email doesn't create an account either", async () => {
  const person = await atProvider({ email: email("new"), password: password(), emailVerified: false });
  assert.equal((await throughProvider(google, person)).token, undefined);
  assert.equal(await findUser("duebird", person.email), undefined);
});

test("GitHub: a primary address that isn't verified is refused", async () => {
  const victim = { email: email("ghvictim"), password: password() };
  const subject = await createUser("duebird", victim);
  const asGitHub = (id, emails) => {
    const browser = createBrowser({ github: { id, login: `gh-${id}`, emails } });
    return browser.start({ hint: "github" }).then((result) => browser.finish(result));
  };
  const id = Math.floor(Math.random() * 1e9);
  const other = { email: email("other"), primary: false, verified: true };
  const refused = await asGitHub(id, [{ email: victim.email, primary: true, verified: false }, other]);
  assert.equal(refused.token, undefined);
  assert.deepEqual(await admin("GET", `/duebird/users/${subject}/federated-identity`), []);

  const linked = await asGitHub(id, [{ email: victim.email, primary: true, verified: true }, other]);
  assert.equal(claimsOf(linked.token).sub, subject);
});

test("a one-time code is asked for however the person signs in, once it's set up (TC-AUTH-2.2)", async () => {
  const person = await atProvider({ email: email("mfa"), password: password() });
  await createUser("duebird", person);
  // Asking for level mfa sets up an authenticator app at first.
  const browser = createBrowser();
  const setup = await browser.submit(await browser.start({ acr: "mfa" }), { username: person.email, password: person.password });
  const secret = /name="totpSecret" value="([^"]+)"/.exec(setup.page)?.[1];
  assert.ok(secret, titleOf(setup.page));
  const enrolled = await browser.finish(await browser.submit(setup, { totp: await authenticatorApp(secret)(), userLabel: "test" }));
  assert.ok(enrolled.token);
  assert.equal((await withPassword(person)).token, undefined);

  // One account for each way in: Keycloak accepts a code only once.
  const [direct, byLink, bySocial] = await Promise.all(["mfa1", "mfa2", "mfa3"].map(async (name) => {
    const someone = await atProvider({ email: email(name), password: password() });
    return { ...someone, app: await createUserWithApp(someone) };
  }));
  const signedIn = await withPassword(direct, direct);
  assert.equal(claimsOf(signedIn.token).acr, "mfa");
  assert.equal(claimsOf((await withLink(byLink.email, byLink)).token).acr, "mfa");
  const social = createBrowser();
  const asked = await throughProvider(google, bySocial, { browser: social });
  assert.equal(asked.token, undefined);
  assert.equal(claimsOf((await social.finish(await social.submit(asked, { otp: await bySocial.app() }))).token).acr, "mfa");

  // An open session isn't a fresh check: a new sign-in without one is level 1.
  const again = await browser.finish(await browser.start());
  assert.notEqual(claimsOf(again.token).acr, "mfa");
});

test("the spike 4 takeover: a provider's session can't set a password or a code (TC-SSO-1.4)", async () => {
  const victim = { email: email("bob"), password: password() };
  const subject = await createUser("duebird", victim);
  const bob = await atProvider({ email: victim.email, password: password() });
  const credentials = () => admin("GET", `/duebird/users/${subject}/credentials`);
  const before = await credentials();

  const browser = createBrowser();
  const { token } = await throughProvider(orgA, bob, { realm: "duebird-sso", browser });
  const claims = claimsOf(token);
  assert.equal(claims.identity_provider, orgA);
  assert.notEqual(claims.sub, subject);
  for (const kcAction of ["UPDATE_PASSWORD", "CONFIGURE_TOTP"]) {
    const attempt = await browser.start({ realm: "duebird-sso", kcAction });
    assert.doesNotMatch(attempt.page ?? "", /password-new|totpSecret/);
    assert.notEqual(attempt.action, "success");
  }
  assert.deepEqual(await credentials(), before);

  // TC-SSO-1.1: the same subject at another organization's provider is someone else.
  const other = claimsOf((await throughProvider(orgB, bob, { realm: "duebird-sso" })).token);
  assert.equal(other.identity_provider, orgB);
  assert.notEqual(other.sub, claims.sub);

  // There's no way in without a provider.
  const direct = await createBrowser().start({ realm: "duebird-sso" });
  assert.doesNotMatch(direct.page ?? "", /name="password"/);
  assert.equal(direct.code ?? null, null);
});
