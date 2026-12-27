// API keys (API-1), and the exchange of one for a short-lived token (API-2). A key is shown
// once. Duebird keeps its hash, which the API can write and compare but not read
// (migration 009).
import { randomBytes } from "node:crypto";
import { ApiError, conflict, notFound, unauthorized } from "../errors.js";
import { TOKEN_SECONDS } from "../auth/api-tokens.js";
import { isWithin } from "../auth/policy.js";
import { hashToken } from "../random.js";

export const MAX_ACTIVE_KEYS = 50; // as many as `keepApiKeyIds` can name
export const MAX_NEW_KEYS = 10; // in 24 hours, for an organization (sensitive-flows.md)

// `dbk_` is what secret scanners look for (SC-API-1.1): see .gitleaks.toml.
const newKey = () => `dbk_live_${randomBytes(32).toString("hex")}`;
const KEY = /^dbk_live_[0-9a-f]{64}$/;
const PREFIX_LENGTH = "dbk_live_ab12".length;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const present = ({ publicId, name, prefix, scopes, creatorPublicId, creatorDisplayName, lastUsedAt, expiresAt }) => ({
  id: publicId, name, prefix, scopes, createdBy: { id: creatorPublicId, displayName: creatorDisplayName }, lastUsedAt,
  ...(expiresAt && { expiresAt }),
});

// The client ID is the key's ID, and the client secret the key (RFC 6749, 2.3.1).
function readCredentials(header) {
  const encoded = /^Basic ([A-Za-z0-9+/]+={0,2})$/i.exec(header ?? "")?.[1];
  const [id, key, ...rest] = Buffer.from(encoded ?? "", "base64").toString("utf8").split(":");
  return rest.length === 0 && UUID.test(id) && KEY.test(key) ? { id, key } : null;
}

export function createApiKeys({ database, apiTokens, notifyOwners, log }) {
  return {
    list: ({ membership }) => database.withOrganization(membership, async ({ apiKeys }) => (await apiKeys.list()).map(present)),

    async create({ membership, fields: { name, scopes, expiresInDays }, creator }, requestId) {
      const about = { requestId, organizationId: membership.organizationPublicId, actor: creator.publicId };
      const key = newKey();
      const { made, count } = await database.withOrganization(membership, async ({ apiKeys }) => {
        const { active, today } = await apiKeys.count();
        if (active >= MAX_ACTIVE_KEYS) throw conflict("too_many_keys", `An organization can have ${MAX_ACTIVE_KEYS} API keys. Revoke one first.`);
        if (today >= MAX_NEW_KEYS) return { count: today };
        return { made: await apiKeys.create({
          name, prefix: key.slice(0, PREFIX_LENGTH), keyHash: hashToken(key), scopes, expiresInDays, createdBy: creator.id }) };
      });
      if (!made) {
        log("api_key.limit", { alert: true, ...about, count });
        notifyOwners(membership, `Your organization reached its limit of ${MAX_NEW_KEYS} new API keys in 24 hours. Another one was refused.`, requestId);
        throw new ApiError(429, "api_key_limit", `Your organization can create ${MAX_NEW_KEYS} API keys in 24 hours. Try again later.`);
      }
      log("api_key.created", { ...about, target: made.publicId, scopes });
      notifyOwners(membership, `An API key was created, starting with ${made.prefix}. It can use: ${scopes.join(", ")}.`, requestId);
      return { ...present({ ...made, creatorPublicId: creator.publicId, creatorDisplayName: creator.displayName }), key };
    },

    async revoke({ membership, keyId, actor }, requestId) {
      if (!await database.withOrganization(membership, ({ apiKeys }) => apiKeys.revoke(keyId))) throw notFound();
      log("api_key.revoked", { requestId, organizationId: membership.organizationPublicId, actor, target: keyId });
    },

    // Unknown, wrong, revoked and expired all get the same answer.
    async issueToken({ authorization, scope }, requestId) {
      const credentials = readCredentials(authorization);
      const organizationId = credentials && await database.checkApiKey(credentials.id, hashToken(credentials.key));
      if (!organizationId) {
        log("api_key.token_refused", { requestId, reason: "bad_credentials", target: credentials?.id });
        throw unauthorized();
      }
      const key = await database.withOrganization({ organizationId }, ({ apiKeys }) => apiKeys.use(credentials.id));
      if (!key) throw unauthorized(); // revoked at this very moment
      // Exactly what was asked for, or nothing: never more, and never quietly less (SC-API-2.1).
      const scopes = [...new Set((scope ?? "").split(" ").filter(Boolean))];
      if (!isWithin(scopes, key.scopes)) {
        log("api_key.token_refused", { requestId, reason: "scope", target: credentials.id });
        throw new ApiError(400, "invalid_scope", "Name one or more scopes, all of which the key has.");
      }
      const token = await apiTokens.issue({ keyId: credentials.id, scopes });
      log("api_key.token_issued", { requestId, target: credentials.id, scopes });
      return { access_token: token, token_type: "Bearer", expires_in: TOKEN_SECONDS, scope: scopes.join(" ") };
    },
  };
}
