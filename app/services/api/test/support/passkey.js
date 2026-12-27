// A passkey in software, as far as Keycloak's pages need one (WebAuthn level 2). Like a real
// one, it signs what the page asks for together with the address the browser is really at,
// so a page anywhere else gets a signature that Keycloak refuses.
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";

const sha256 = (data) => createHash("sha256").update(data).digest();
const [PRESENT, VERIFIED, HAS_KEY] = [0x01, 0x04, 0x40];

// Just enough CBOR: small integers, bytes, text and maps.
function cbor(value) {
  const head = (major, n) => (n < 24 ? Buffer.from([major << 5 | n]) : n < 256 ? Buffer.from([major << 5 | 24, n]) : Buffer.from([major << 5 | 25, n >> 8, n & 255]));
  if (typeof value === "number") return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
  if (typeof value === "string") return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)]);
  return Buffer.concat([head(5, value.size), ...[...value].flatMap(([key, inner]) => [cbor(key), cbor(inner)])]);
}

const setting = (page, name) => new RegExp(`\\b${name}\\s*:\\s*"([^"]*)"`).exec(page)?.[1];

export function createPasskey() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const id = randomBytes(32);
  let userHandle;
  let uses = 0;
  const authData = (rpId, flags, rest = Buffer.alloc(0)) => {
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(uses += 1);
    return Buffer.concat([sha256(rpId), Buffer.from([flags]), counter, rest]);
  };
  const clientData = (type, page, origin) => Buffer.from(JSON.stringify({ type, challenge: setting(page, "challenge"), origin, crossOrigin: false }));

  return {
    // The fields that the enrolment page sends.
    register({ url, page }) {
      userHandle = setting(page, "userid");
      const { x, y } = publicKey.export({ format: "jwk" });
      const key = cbor(new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(x, "base64url")], [-3, Buffer.from(y, "base64url")]]));
      const data = authData(setting(page, "rpId") || new URL(url).hostname, PRESENT | VERIFIED | HAS_KEY, Buffer.concat([Buffer.alloc(16), Buffer.from([0, id.length]), id, key]));
      return {
        clientDataJSON: clientData("webauthn.create", page, new URL(url).origin).toString("base64url"),
        attestationObject: cbor(new Map([["fmt", "none"], ["attStmt", new Map()], ["authData", data]])).toString("base64url"),
        publicKeyCredentialId: id.toString("base64url"), authenticatorLabel: "Test key", transports: "usb",
      };
    },
    // The fields that the sign-in page sends. `origin`: where the browser really is.
    // `verified`: whether the person proved to the key that it's them.
    answer({ url, page }, { origin = new URL(url).origin, verified = true } = {}) {
      const data = authData(setting(page, "rpId") || new URL(url).hostname, PRESENT | (verified ? VERIFIED : 0));
      const client = clientData("webauthn.get", page, origin);
      return {
        clientDataJSON: client.toString("base64url"), authenticatorData: data.toString("base64url"),
        signature: sign("sha256", Buffer.concat([data, sha256(client)]), privateKey).toString("base64url"),
        credentialId: id.toString("base64url"), userHandle,
      };
    },
  };
}
