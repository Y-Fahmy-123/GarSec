// Verifies access tokens from Keycloak: signature through the realm's JWKS, then
// issuer, audience, expiry and token type. Two realms are accepted (ADR-005):
// `duebird` for people who sign in directly, and `duebird-sso` for people whose
// organization's own provider vouches for them.
import { createRemoteJWKSet, customFetch, decodeJwt, errors, jwtVerify } from "jose";

// jose codes that mean "the keys couldn't be read", not "the token is bad".
const KEYS_UNAVAILABLE = new Set(["ERR_JWKS_TIMEOUT", "ERR_JWKS_INVALID", "ERR_JOSE_GENERIC"]);
const PROVIDER = /^org-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

export class InvalidTokenError extends Error {
  constructor(code) {
    super("invalid token");
    this.name = "InvalidTokenError";
    this.code = code;
  }
}

// The name of an organization's provider in the duebird-sso realm.
export const providerAlias = (organizationPublicId) => `org-${organizationPublicId}`;

export const createTokenVerifier = ({ url, audience, direct, sso }, http) =>
  createVerifier({ url, audience, realms: [[direct, readDirect], [sso, readSso]] }, http);

// `realms`: pairs of { realm, issuer } and what to read from that realm's tokens.
export function createVerifier({ url, audience, realms: accepted }, http) {
  const keysOf = ({ realm }) => createRemoteJWKSet(
    new URL(`${url}/realms/${encodeURIComponent(realm)}/protocol/openid-connect/certs`), {
      [customFetch]: async (target) => {
        const { status, text } = await http.request(target);
        return new Response(text, { status });
      },
    });
  const realms = new Map(accepted.map(([realm, read]) => [realm.issuer, { keys: keysOf(realm), read }]));

  // Resolves to who signed in and how:
  // { subject, email, signedInAt, mfa, provider }. `provider` is the public ID of
  // the organization whose provider was used, or null for a direct sign-in.
  // Throws InvalidTokenError for a bad token and anything else when the keys
  // can't be fetched.
  return async function verifyToken(token) {
    let payload, realm;
    try {
      // Read before it's checked, only to choose which realm's keys must match.
      const issuer = decodeJwt(token).iss;
      realm = realms.get(issuer);
      if (!realm) throw new InvalidTokenError("unknown_issuer");
      ({ payload } = await jwtVerify(token, realm.keys, {
        issuer,
        audience,
        algorithms: ["RS256"],
        requiredClaims: ["sub", "exp", "iat", "auth_time"],
      }));
    } catch (error) {
      if (error instanceof errors.JOSEError && !KEYS_UNAVAILABLE.has(error.code)) {
        throw new InvalidTokenError(error.code);
      }
      throw error;
    }
    // Keycloak signs ID and refresh tokens too; only access tokens open the API.
    if (payload.typ !== "Bearer") throw new InvalidTokenError("wrong_token_type");
    if (!Number.isInteger(payload.auth_time)) throw new InvalidTokenError("no_sign_in_time");
    return Object.freeze({ subject: payload.sub, signedInAt: payload.auth_time, ...realm.read(payload) });
  };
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
