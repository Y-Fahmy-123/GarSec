// Where an organization wants to hear about its invoices (WHK-1). The worker delivers
// (app/services/worker/src/webhooks.py), and checks the address again each time: the
// check here only catches mistakes early (SC-WHK-1.1).
import { randomBytes } from "node:crypto";
import { ApiError, conflict, notFound } from "../errors.js";
import { OutboundError } from "../http/safe-client.js";
import { signingSecret } from "./signing.js";

export const MAX_ENDPOINTS = 10;

// One answer for every reason, so it can't be used to look around Duebird's network.
const refused = () => new ApiError(400, "url_refused", "The URL must be a public HTTPS address on port 443.");
const present = ({ publicId, url, events, status, createdAt }) => ({ id: publicId, url, events, status, createdAt });

export function createWebhookEndpoints({ database, publicHttp, signingKey, log }) {
  const record = (event, membership, actor, target, requestId) =>
    log(event, { requestId, organizationId: membership.organizationPublicId, actor, target }); // not the URL: it can hold a secret

  return {
    list: ({ membership }) => database.withOrganization(membership, async ({ webhookEndpoints }) => (await webhookEndpoints.list()).map(present)),

    async create({ membership, fields: { url, events }, creator }, requestId) {
      try {
        await publicHttp.check(url);
      } catch (error) {
        if (error instanceof OutboundError) throw refused();
        throw error;
      }
      const parsed = new URL(url);
      parsed.hash = ""; // never sent, so it would only mislead
      const salt = randomBytes(32);
      const endpoint = await database.withOrganization(membership, async ({ webhookEndpoints }) => {
        if (await webhookEndpoints.count() >= MAX_ENDPOINTS) {
          throw conflict("too_many_endpoints", `An organization can have ${MAX_ENDPOINTS} webhook endpoints. Delete one first.`);
        }
        return webhookEndpoints.create({ url: parsed.href, events, salt, createdBy: creator.id });
      });
      record("webhook.endpoint_created", membership, creator.publicId, endpoint.publicId, requestId);
      return { ...present(endpoint), signingSecret: signingSecret(signingKey, salt) };
    },

    async remove({ membership, endpointId, actor }, requestId) {
      if (!await database.withOrganization(membership, ({ webhookEndpoints }) => webhookEndpoints.remove(endpointId))) throw notFound();
      record("webhook.endpoint_deleted", membership, actor, endpointId, requestId);
    },
  };
}
