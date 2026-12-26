// Request schemas, enforced at the edge (SC-X.4). api/openapi.yaml is the source
// of truth; test/security/contract.test.js fails if these drift from it. They
// are repeated here because the image is built from this folder alone.
import Ajv from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { badRequest, notFound } from "./errors.js";

export const schemas = {
  Role: { type: "string", enum: ["owner", "accountant", "viewer"] },
  SignupRequest: {
    type: "object",
    required: ["email", "organizationName"],
    additionalProperties: false,
    properties: {
      email: { type: "string", format: "email", maxLength: 254 },
      organizationName: { type: "string", minLength: 1, maxLength: 120, pattern: "^[^\\x00-\\x1f\\x7f]+$" },
      referralCode: { type: "string", pattern: "^[A-Za-z0-9]{8,16}$" },
    },
  },
  LinkToken: {
    type: "object",
    required: ["token"],
    additionalProperties: false,
    properties: { token: { type: "string", minLength: 43, maxLength: 64 } },
  },
  InviteCreate: {
    type: "object",
    required: ["email", "role"],
    additionalProperties: false,
    properties: {
      email: { type: "string", format: "email", maxLength: 254 },
      role: { $ref: "#/components/schemas/Role" },
    },
  },
  MemberUpdate: {
    type: "object",
    required: ["role"],
    additionalProperties: false,
    properties: {
      role: { $ref: "#/components/schemas/Role" },
      keepApiKeyIds: {
        type: "array",
        maxItems: 50,
        items: { type: "string", format: "uuid" },
        description: "When demoting an owner: keys they created that stay active. All others are revoked.",
      },
    },
  },
  SsoDomainCreate: {
    type: "object",
    required: ["domain"],
    additionalProperties: false,
    properties: { domain: { type: "string", format: "hostname", maxLength: 253 } },
  },
  SsoConfigUpdate: {
    oneOf: [{ $ref: "#/components/schemas/SsoOidcUpdate" }, { $ref: "#/components/schemas/SsoSamlUpdate" }],
  },
  SsoOidcUpdate: {
    type: "object",
    required: ["issuer", "clientId", "clientSecret"],
    additionalProperties: false,
    properties: {
      protocol: { type: "string", const: "oidc" },
      issuer: { type: "string", format: "uri", pattern: "^https://[^?#]+$", maxLength: 500 },
      clientId: { type: "string", minLength: 1, maxLength: 200 },
      clientSecret: { type: "string", minLength: 1, maxLength: 500, writeOnly: true },
      enforced: { type: "boolean" },
    },
  },
  SsoSamlUpdate: {
    type: "object",
    required: ["protocol", "issuer", "signOnUrl", "certificate"],
    additionalProperties: false,
    properties: {
      protocol: { type: "string", const: "saml" },
      issuer: { type: "string", minLength: 1, maxLength: 500, description: "The provider's entity ID." },
      signOnUrl: { type: "string", format: "uri", pattern: "^https://", maxLength: 500 },
      certificate: { type: "string", maxLength: 8000, description: "The provider's signing certificate, PEM." },
      enforced: { type: "boolean" },
    },
  },
};

const ajv = new Ajv({ strict: true });
addFormats(ajv, ["email", "hostname", "uri", "uuid"]);
ajv.addVocabulary(["components"]);
ajv.addSchema({ $id: "contract", components: { schemas } });

export function validateBody(schemaName) {
  const validate = ajv.compile({ $ref: `contract#/components/schemas/${schemaName}` });
  return (req, _res, next) => next(validate(req.body) ? undefined : badRequest());
}

// Every ID in a path is a UUID. Anything else names nothing, so it's a 404, and
// it never reaches a query.
const isUuid = ajv.compile({ type: "string", format: "uuid" });
export const validatePath = (req, _res, next) =>
  next(Object.values(req.params).every((value) => isUuid(value)) ? undefined : notFound());
