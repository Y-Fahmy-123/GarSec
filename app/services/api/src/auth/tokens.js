// Verifies access tokens issued by the `duebird` realm: signature through the
// realm's JWKS, then issuer, audience, expiry and token type.
import { createRemoteJWKSet, customFetch, errors, jwtVerify } from "jose";

// jose codes that mean "the keys couldn't be read", not "the token is bad".
const KEYS_UNAVAILABLE = new Set(["ERR_JWKS_TIMEOUT", "ERR_JWKS_INVALID", "ERR_JOSE_GENERIC"]);

export class InvalidTokenError extends Error {
  constructor(code) {
    super("invalid token");
    this.name = "InvalidTokenError";
    this.code = code;
  }
}

export function createTokenVerifier({ url, realm, issuer, audience }, http) {
  const jwksUrl = new URL(`${url}/realms/${encodeURIComponent(realm)}/protocol/openid-connect/certs`);
  const jwks = createRemoteJWKSet(jwksUrl, {
    [customFetch]: async (target) => {
      const { status, text } = await http.request(target);
      return new Response(text, { status });
    },
  });

  // Resolves to the token's subject. Throws InvalidTokenError for a bad token
  // and anything else when the keys can't be fetched.
  return async function verifyToken(token) {
    let payload;
    try {
      ({ payload } = await jwtVerify(token, jwks, {
        issuer,
        audience,
        algorithms: ["RS256"],
        requiredClaims: ["sub", "exp", "iat"],
      }));
    } catch (error) {
      if (error instanceof errors.JOSEError && !KEYS_UNAVAILABLE.has(error.code)) {
        throw new InvalidTokenError(error.code);
      }
      throw error;
    }
    // Keycloak signs ID and refresh tokens too; only access tokens open the API.
    if (payload.typ !== "Bearer") throw new InvalidTokenError("wrong_token_type");
    // Keycloak won't sign in an unverified account; this holds even if the
    // realm's settings change.
    if (payload.email_verified !== true) throw new InvalidTokenError("email_not_verified");
    return payload.sub;
  };
}
