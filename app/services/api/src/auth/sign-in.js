// Signing in with a browser: the authorization code flow with PKCE, from this service to
// Keycloak and back (ADR-005). The browser never sees a token. It gets a session cookie
// once the token has passed the same checks as any other.
import { createHash, timingSafeEqual } from "node:crypto";
import { OutboundError } from "../http/safe-client.js";
import { describeError } from "../log.js";
import { hashToken, newToken } from "../random.js";
import { clearCookie, readCookie, setCookie } from "./sessions.js";
import { InvalidTokenError, providerAlias } from "./tokens.js";

const COOKIE = "__Host-duebird_signin";
const LIFETIME_MS = 10 * 60_000;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const keyOf = (state) => `signin:${hashToken(state).toString("hex")}`;
const redirect = (res, to) => res.set("location", to).status(302).end();
const same = (a, b) => typeof a === "string" && typeof b === "string" && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

// `ways`: for "member", "sso" and "staff", { session, client, issuer, callback, home, verify,
// parameters }.
export function createSignIn({ store, sessions, keycloak, ways, log }) {
  return {
    // To Keycloak's page. What comes back has to match what this browser was given
    // (T-IDN-27), so nobody can be signed in to someone else's account by a link.
    async start(name, res, { organization } = {}) {
      const { client, issuer, callback, parameters } = ways[name];
      const [state, verifier] = [newToken(), newToken()];
      await store.set(keyOf(state), JSON.stringify({ name, verifier }), LIFETIME_MS);
      setCookie(res, COOKIE, state, LIFETIME_MS);
      redirect(res, `${issuer}/protocol/openid-connect/auth?${new URLSearchParams({
        client_id: client.id, response_type: "code", scope: "openid", redirect_uri: callback, state,
        code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
        ...parameters, ...(organization && { kc_idp_hint: providerAlias(organization) }) })}`);
    },

    // Back from Keycloak. `names`: the ways that may end at this address. Every failure
    // looks the same in the browser, and the log knows more.
    async finish(names, req, res) {
      const { home } = ways[names[0]];
      try {
        const { state, code } = req.query;
        const given = readCookie(req, COOKIE);
        clearCookie(res, COOKIE);
        if (!TOKEN.test(state) || !same(given, state)) throw new InvalidTokenError("foreign_sign_in");
        const text = await store.take(keyOf(state)); // works once
        const started = text && JSON.parse(text);
        if (!started || !names.includes(started.name)) throw new InvalidTokenError("unknown_sign_in");
        if (typeof code !== "string" || code === "" || code.length > 2000) throw new InvalidTokenError("no_code");
        const { session, client, callback, verify } = ways[started.name];
        const { accessToken, refreshToken } = await keycloak.exchangeCode({ client, code, verifier: started.verifier, callback });
        const person = await verify(accessToken);
        await sessions.start(session, req, res, { ...person, way: started.name, refreshToken });
        log("auth.signed_in", { requestId: req.id, kind: session, way: started.name, subject: person.subject, mfa: person.mfa });
        redirect(res, home);
      } catch (error) {
        if (!(error instanceof InvalidTokenError) && !(error instanceof OutboundError)) throw error;
        log("auth.sign_in_failed", { requestId: req.id, reason: error.code, ...(error instanceof OutboundError && describeError(error)) });
        redirect(res, `${home}?signin=failed`);
      }
    },

    // Here first, then at Keycloak (SC-AUTH-3.1). If Keycloak can't be reached, the cookie
    // is dead all the same.
    async signOut(res, session, requestId) {
      await sessions.end(res, session);
      log("auth.signed_out", { requestId, kind: session.kind, subject: session.subject });
      await keycloak.endSession({ client: ways[session.way].client, refreshToken: session.refreshToken })
        .catch((error) => log("auth.sign_out_failed", { requestId, subject: session.subject, ...describeError(error) }));
    },
  };
}
