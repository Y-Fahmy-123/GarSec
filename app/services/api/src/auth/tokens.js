// Verifies access tokens: signature by the issuer's keys, then issuer, audience,
// expiry and token type. Three issuers are accepted (ADR-005), each with keys of its
// own: the realm `duebird` for people who sign in directly, `duebird-sso` for people
// whose organization's own provider vouches for them, and this API itself for tokens
// that were exchanged for an API key (api-tokens.js).
import { createRemoteJWKSet, customFetch, decodeJwt, errors, jwtVerify } from "jose";
import { TOKEN_SECONDS, TOKEN_TYPE } from "./api-tokens.js";

// jose codes that mean "the keys couldn't be read", not "the token is bad".
const KEYS_UNAVAILABLE = new Set(["ERR_JWKS_TIMEOUT", "ERR_JWKS_INVALID", "ERR_JOSE_GENERIC"]);
const PROVIDER = /^org-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export class InvalidTokenError extends Error {
  constructor(code) {
    super("invalid token");
    this.name = "InvalidTokenError";
    this.code = code;
  }
}

// The name of an organization's provider in the duebird-sso realm.
export const providerAlias = (organizationPublicId) => `org-${organizationPublicId}`;

export const createTokenVerifier = ({ url, audience, direct, sso }, http, apiTokens) =>
  createVerifier({ url, audience, realms: [[direct, readDirect], [sso, readSso]], apiTokens }, http);

// `realms`: pairs of { realm, issuer } and what to read from that realm's tokens.
// `apiTokens`: this API's own issuer, for whoever accepts those too.
export function createVerifier({ url, audience, realms, apiTokens }, http) {
  const keysOf = ({ realm }) => createRemoteJWKSet(
    new URL(`${url}/realms/${encodeURIComponent(realm)}/protocol/openid-connect/certs`), {
      [customFetch]: async (target) => {
        const { status, text } = await http.request(target);
        return new Response(text, { status });
      },
    });
  const person = { requiredClaims: ["sub", "exp", "iat", "auth_time"] };
  const issuers = new Map(realms.map(([realm, read]) => [realm.issuer, { keys: keysOf(realm), rules: person, read: readPerson(read) }]));
  if (apiTokens) issuers.set(apiTokens.issuer, { keys: apiTokens.keys, rules: { requiredClaims: ["sub", "exp", "iat"], typ: TOKEN_TYPE }, read: readApiToken });
  if (issuers.size !== realms.length + (apiTokens ? 1 : 0)) throw new Error("every issuer needs an address of its own");

  // Resolves to who signed in and how:
  // { subject, email, signedInAt, mfa, provider }. `provider` is the public ID of
  // the organization whose provider was used, or null for a direct sign-in. For an API
  // token: { subject, apiToken: true, scopes, mfa: false }, where `subject` is the key's ID.
  // Throws InvalidTokenError for a bad token and anything else when the keys
  // can't be fetched.
  return async function verifyToken(token) {
    let payload, issuedBy;
    try {
      // Read before it's checked, only to choose whose keys must match.
      const issuer = decodeJwt(token).iss;
      issuedBy = issuers.get(issuer);
      if (!issuedBy) throw new InvalidTokenError("unknown_issuer");
      ({ payload } = await jwtVerify(token, issuedBy.keys, { issuer, audience, algorithms: ["RS256"], ...issuedBy.rules }));
    } catch (error) {
      if (error instanceof errors.JOSEError && !KEYS_UNAVAILABLE.has(error.code)) {
        throw new InvalidTokenError(error.code);
      }
      throw error;
    }
    return Object.freeze({ subject: payload.sub, ...issuedBy.read(payload) });
  };
}

const readPerson = (read) => (payload) => {
  // Keycloak signs ID and refresh tokens too; only access tokens open the API.
  if (payload.typ !== "Bearer") throw new InvalidTokenError("wrong_token_type");
  if (!Number.isInteger(payload.auth_time)) throw new InvalidTokenError("no_sign_in_time");
  return { signedInAt: payload.auth_time, ...read(payload) };
};

// Whether the key still works is looked up for every request (callers.js).
function readApiToken({ sub, iat, exp, scope }) {
  if (!UUID.test(sub) || typeof scope !== "string" || scope === "") throw new InvalidTokenError("not_an_api_token");
  // Also if one was ever signed with a later end.
  if (exp - iat > TOKEN_SECONDS) throw new InvalidTokenError("lifetime_too_long");
  return { apiToken: true, scopes: Object.freeze(scope.split(" ")), mfa: false, provider: null };
}

function readDirect(payload) {
  // Keycloak won't sign in an unverified account; this holds even if the
  // realm's settings change.
  if (payload.email_verified !== true) throw new InvalidTokenError("email_not_verified");
  return { email: emailOf(payload), mfa: payload.acr === "mfa", provider: null };
}

// The provider can claim any email, so what it says is worth something only in
// domains its organization has verified (callers.js). It can't vouch for MFA.
function readSso(payload) {
  const provider = PROVIDER.exec(payload.identity_provider ?? "")?.[1];
  if (!provider) throw new InvalidTokenError("no_provider");
  return { email: emailOf(payload), mfa: false, provider };
}

function emailOf({ email }) {
  if (typeof email !== "string" || !/^[^@\s]+@[^@\s]+$/.test(email)) throw new InvalidTokenError("no_email");
  return email.toLowerCase();
}
