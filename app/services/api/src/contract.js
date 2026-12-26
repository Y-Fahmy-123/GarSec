// Request schemas, enforced at the edge (SC-X.4). api/openapi.yaml is the source
// of truth; test/security/contract.test.js fails if these drift from it. They
// are repeated here because the image is built from this folder alone.
import Ajv from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { badRequest } from "./errors.js";

export const schemas = {
  OrganizationCreate: {
    type: "object",
    required: ["organizationName", "email", "displayName", "password"],
    additionalProperties: false,
    properties: {
      organizationName: { type: "string", minLength: 1, maxLength: 120, pattern: "^[^\\x00-\\x1f\\x7f]+$" },
      email: { type: "string", format: "email", maxLength: 254 },
      displayName: { type: "string", minLength: 1, maxLength: 120, pattern: "^[^\\x00-\\x1f\\x7f]+$" },
      password: { type: "string", minLength: 12, maxLength: 128, writeOnly: true },
    },
  },
  LoginRequest: {
    type: "object",
    required: ["email", "password"],
    additionalProperties: false,
    properties: {
      email: { type: "string", format: "email", maxLength: 254 },
      password: { type: "string", minLength: 1, maxLength: 128, writeOnly: true },
    },
  },
};

const ajv = new Ajv({ strict: true });
addFormats(ajv, ["email"]);

export function validateBody(schemaName) {
  const validate = ajv.compile(schemas[schemaName]);
  return (req, _res, next) => next(validate(req.body) ? undefined : badRequest());
}
