import { createHash, randomBytes } from "node:crypto";

// Tokens for links: 256 random bits, 43 characters (SC-X.12). Only the hash is
// ever stored. A plain hash is enough because the token can't be guessed.
export const newToken = () => randomBytes(32).toString("base64url");
export const hashToken = (token) => createHash("sha256").update(token).digest();
