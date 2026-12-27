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
  CustomerWrite: {
    type: "object",
    required: ["name"],
    additionalProperties: false,
    properties: {
      name: { type: "string", minLength: 1, maxLength: 200 },
      email: { type: "string", format: "email", maxLength: 254 },
      phone: { type: "string", pattern: "^\\+[1-9][0-9]{6,14}$" },
      address: { type: "string", maxLength: 500 },
      taxId: { type: "string", maxLength: 40 },
    },
  },
  InvoiceWrite: {
    type: "object",
    required: ["customerId", "lineItems", "dueDate"],
    additionalProperties: false,
    description: "Writable fields only. Status, totals, tax and payment fields are server-set.",
    properties: {
      customerId: { type: "string", format: "uuid" },
      dueDate: { type: "string", format: "date" },
      notes: { type: "string", maxLength: 2000 },
      lineItems: { type: "array", minItems: 1, maxItems: 200, items: { $ref: "#/components/schemas/LineItem" } },
    },
  },
  LineItem: {
    type: "object",
    required: ["description", "quantity", "unitAmount"],
    additionalProperties: false,
    properties: {
      description: { type: "string", minLength: 1, maxLength: 300 },
      quantity: { type: "integer", minimum: 1, maximum: 1000000 },
      unitAmount: {
        type: "integer", minimum: 0, maximum: 100000000000, description: "Amount in minor units (cents). Never a float.",
      },
    },
  },
  AbuseReport: {
    type: "object",
    required: ["reportToken", "reason"],
    additionalProperties: false,
    properties: {
      reportToken: { type: "string", minLength: 43, maxLength: 64 },
      reason: { type: "string", enum: ["fake", "unwanted", "other"] },
    },
  },
  ProviderEvent: {
    type: "object",
    required: ["id", "type", "created", "data"],
    properties: {
      id: { type: "string" },
      type: { type: "string", enum: ["payment.succeeded", "payment.failed", "refund.succeeded", "refund.failed"] },
      created: { type: "integer" },
      data: { type: "object" },
    },
  },
  RefundCreate: {
    type: "object",
    required: ["amount", "reason"],
    additionalProperties: false,
    properties: {
      amount: { type: "integer", minimum: 1, maximum: 100000000000, description: "Amount in minor units (cents). Never a float." },
      reason: { type: "string", minLength: 3, maxLength: 500 },
    },
  },
  CreditNoteCreate: {
    type: "object",
    required: ["amount", "reason"],
    additionalProperties: false,
    properties: {
      amount: { type: "integer", minimum: 1, maximum: 100000000000, description: "Amount in minor units (cents). Never a float." },
      reason: { type: "string", minLength: 3, maxLength: 500 },
    },
  },
  WebhookEndpointCreate: {
    type: "object",
    required: ["url", "events"],
    additionalProperties: false,
    properties: {
      url: { type: "string", format: "uri", pattern: "^https://", maxLength: 2000 },
      events: {
        type: "array", minItems: 1, uniqueItems: true,
        items: { type: "string", enum: ["invoice.sent", "invoice.paid", "invoice.voided", "payment.refunded", "credit_note.issued"] },
      },
    },
  },
  ReminderSettings: {
    type: "object",
    additionalProperties: false,
    properties: {
      enabled: { type: "boolean" },
      daysAfterDue: { type: "array", maxItems: 5, items: { type: "integer", minimum: 1, maximum: 90 } },
      channels: { type: "array", uniqueItems: true, items: { type: "string", enum: ["email", "sms"] } },
    },
  },
  ReminderRequest: {
    type: "object",
    required: ["channels"],
    additionalProperties: false,
    properties: {
      channels: { type: "array", minItems: 1, uniqueItems: true, items: { type: "string", enum: ["email", "sms"] } },
      extraRecipients: {
        type: "array", maxItems: 3, uniqueItems: true, description: "Additional phone numbers or emails at the customer, at most 3",
        items: { type: "string", maxLength: 254 },
      },
    },
  },
  ReportWrite: {
    type: "object",
    required: ["name", "columns"],
    additionalProperties: false,
    properties: {
      name: { type: "string", minLength: 1, maxLength: 120 },
      columns: {
        type: "array", minItems: 1, maxItems: 20, uniqueItems: true,
        items: {
          type: "string", enum: ["invoice_number", "customer_name", "status", "issue_date", "due_date", "total", "amount_paid", "amount_due", "currency"],
        },
      },
      filters: {
        type: "object",
        additionalProperties: false,
        properties: {
          status: { type: "array", items: { type: "string", enum: ["draft", "sent", "partially_paid", "paid", "void"] } },
          dueFrom: { type: "string", format: "date" },
          dueTo: { type: "string", format: "date" },
        },
      },
    },
  },
  Scope: {
    type: "string",
    enum: ["customers:read", "customers:write", "invoices:read", "invoices:write", "payments:read", "refunds:write", "attachments:read",
      "attachments:write", "exports:create"],
  },
  ApiKeyCreate: {
    type: "object",
    required: ["name", "scopes"],
    additionalProperties: false,
    properties: {
      name: { type: "string", maxLength: 80 },
      scopes: { type: "array", minItems: 1, uniqueItems: true, items: { $ref: "#/components/schemas/Scope" } },
      expiresInDays: { type: "integer", minimum: 1, maximum: 365 },
    },
  },
  TokenRequest: {
    type: "object",
    required: ["grant_type"],
    properties: {
      grant_type: { type: "string", enum: ["client_credentials"] },
      scope: { type: "string", description: "Space-separated subset of the key's scopes" },
    },
  },
  ExportCreate: {
    type: "object",
    required: ["dataset"],
    additionalProperties: false,
    properties: {
      dataset: { type: "string", enum: ["invoices", "customers", "payments"] },
      from: { type: "string", format: "date" },
      to: { type: "string", format: "date" },
    },
  },
  ImpersonationStart: {
    type: "object",
    required: ["userId", "reason"],
    additionalProperties: false,
    properties: {
      userId: { type: "string", format: "uuid" },
      reason: { type: "string", minLength: 10, maxLength: 500, description: "The organization's owners can read this." },
    },
  },
  BulkRequest: {
    type: "object",
    required: ["action", "invoiceIds"],
    additionalProperties: false,
    properties: {
      action: { type: "string", enum: ["send", "void", "remind"] },
      invoiceIds: { type: "array", minItems: 1, maxItems: 100, uniqueItems: true, items: { type: "string", format: "uuid" } },
    },
  },
};

// Query parameters, by their name under components.parameters.
export const parameters = {
  cursor: { name: "cursor", schema: { type: "string", maxLength: 200 } },
  limit: { name: "limit", schema: { type: "integer", minimum: 1, maximum: 100, default: 25 } },
  q: { name: "q", schema: { type: "string", maxLength: 100 } },
  invoiceStatus: { name: "status", schema: { type: "string", enum: ["draft", "sent", "partially_paid", "paid", "void"] } },
  invoiceSort: {
    name: "sort", schema: { type: "string", enum: ["dueDate", "-dueDate", "total", "-total", "createdAt", "-createdAt"] },
  },
  organization: { name: "organization", schema: { type: "string", format: "uuid" } },
  expand: { name: "expand", schema: { type: "array", maxItems: 2, items: { type: "string", enum: ["customer", "createdBy"] } } },
};

// Request headers, in the same way.
export const headers = {
  idempotencyKey: { name: "Idempotency-Key", schema: { type: "string", minLength: 16, maxLength: 64 } },
};

const ajv = new Ajv({ strict: true });
addFormats(ajv, ["date", "email", "hostname", "uri", "uuid"]);
ajv.addVocabulary(["components"]);
ajv.addSchema({ $id: "contract", components: { schemas } });

// PostgreSQL can't store this character, so no text may contain it.
const hasNul = (value) => (typeof value === "string" ? value.includes("\0")
  : value !== null && typeof value === "object" && Object.values(value).some(hasNul));

export function createValidator(schemaName) {
  const validate = ajv.compile({ $ref: `contract#/components/schemas/${schemaName}` });
  return (value) => validate(value) && !hasNul(value);
}

// The same rules as for a customer's own email and phone.
export const isEmail = ajv.compile(schemas.CustomerWrite.properties.email);
export const isPhone = ajv.compile(schemas.CustomerWrite.properties.phone);

export function validateBody(schemaName) {
  const isValid = createValidator(schemaName);
  return (req, _res, next) => next(isValid(req.body) ? undefined : badRequest());
}

// For a request that must carry nothing, such as startCheckout (SC-PAY-1.1).
export const refuseBody = (req, _res, next) =>
  next(req.get("transfer-encoding") || Number(req.get("content-length") ?? 0) !== 0 ? badRequest() : undefined);

// For operations that move money. Leaves the key in `req.idempotencyKey`.
const isIdempotencyKey = ajv.compile(headers.idempotencyKey.schema);
export function requireIdempotencyKey(req, _res, next) {
  req.idempotencyKey = req.get(headers.idempotencyKey.name);
  return next(isIdempotencyKey(req.idempotencyKey) ? undefined : badRequest());
}

// Leaves the checked values in `req.filters`. As in a body, anything the
// contract doesn't name is refused.
export function validateQuery(...names) {
  const accepted = names.map((name) => parameters[name]);
  const validate = ajv.compile({
    type: "object", additionalProperties: false, properties: Object.fromEntries(accepted.map(({ name, schema }) => [name, schema])),
  });
  const parse = { integer: (text) => (/^\d{1,9}$/.test(text) ? Number(text) : text), array: (text) => text.split(",") };
  return (req, _res, next) => {
    const filters = { ...req.query };
    for (const { name, schema } of accepted) {
      if (typeof filters[name] === "string") filters[name] = parse[schema.type]?.(filters[name]) ?? filters[name];
      else if (filters[name] === undefined && "default" in schema) filters[name] = schema.default;
    }
    // A cursor is the ID of the last item on the page before.
    if (!validate(filters) || hasNul(filters) || (filters.cursor !== undefined && !isUuid(filters.cursor))) return next(badRequest());
    req.filters = filters;
    return next();
  };
}

// Every ID in a path is a UUID. Anything else names nothing, so it's a 404, and
// it never reaches a query.
const isUuid = ajv.compile({ type: "string", format: "uuid" });
export const validatePath = (req, _res, next) =>
  next(Object.values(req.params).every((value) => isUuid(value)) ? undefined : notFound());
