// Access tokens for the public API (API-2). This service signs them itself, with an RS256
// key from the secrets store (ADR-005). They're checked in tokens.js, on the same path as
// the tokens that people get from Keycloak.
import { createHash, createPrivateKey, createPublicKey, randomUUID } from "node:crypto";
import { createLocalJWKSet, SignJWT } from "jose";

export const TOKEN_SECONDS = 15 * 60; // SC-API-2.2
export const TOKEN_TYPE = "at+jwt"; // RFC 9068: nothing else that is ever signed with this key can pass for one

// The key, or an error that stops the start. `text`: PKCS #8 in base64, on one line.
export function readSigningKey(text) {
  let key;
  try {
    key = createPrivateKey({ key: Buffer.from(text, "base64"), format: "der", type: "pkcs8" });
  } catch {
    throw new Error("API_TOKEN_SIGNING_KEY must be a private key: PKCS #8, DER, in base64"); // without the cause, which can quote it
  }
  if (key.asymmetricKeyType !== "rsa" || key.asymmetricKeyDetails.modulusLength < 1024) {
    throw new Error("API_TOKEN_SIGNING_KEY must be an RSA key of at least 1024 bits");
  }
  return key;
}

// `issuer`: this API's own public address.
export function createApiTokens({ issuer, audience, signingKey }) {
  const publicKey = createPublicKey(signingKey);
  const kid = createHash("sha256").update(publicKey.export({ type: "spki", format: "der" })).digest("base64url");
  return {
    issuer,
    keys: createLocalJWKSet({ keys: [{ ...publicKey.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" }] }),
    // It names the key it came from, and no person or organization: those are looked up
    // for every request.
    issue: ({ keyId, scopes }) => new SignJWT({ scope: scopes.join(" ") })
      .setProtectedHeader({ alg: "RS256", kid, typ: TOKEN_TYPE })
      .setIssuer(issuer).setAudience(audience).setSubject(keyId).setJti(randomUUID())
      .setIssuedAt().setExpirationTime(`${TOKEN_SECONDS}s`).sign(signingKey),
  };
}
