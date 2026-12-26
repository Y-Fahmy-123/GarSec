// Proof that an organization owns an email domain: a DNS TXT record (SSO-1).
import { Resolver } from "node:dns/promises";
import { ApiError, badRequest, notFound, unavailable } from "../errors.js";
import { newToken } from "../random.js";

const taken = () => new ApiError(400, "domain_unavailable", "This domain can't be verified for this organization.");
const NO_RECORD = new Set(["ENOTFOUND", "ENODATA"]);

const resolver = new Resolver({ timeout: 3_000, tries: 2 });
const lookupTxt = (name) => resolver.resolveTxt(name);

const present = ({ publicId, domain, status, txtToken }) => ({
  id: publicId, domain, status, txtRecord: `_duebird.${domain} TXT "duebird-verification=${txtToken}"`,
});

export function createDomains({ database, notifyOwners, log, resolveTxt = lookupTxt }) {
  // False only when DNS says that the record isn't there. If DNS can't answer,
  // nobody knows, so it throws and the request is refused.
  async function hasRecord({ domain, txtToken }) {
    try {
      const records = await resolveTxt(`_duebird.${domain}`);
      return records.some((parts) => parts.join("") === `duebird-verification=${txtToken}`);
    } catch (error) {
      if (NO_RECORD.has(error?.code)) return false;
      throw unavailable(error);
    }
  }

  return {
    async add({ membership, domain, actor }, requestId) {
      const name = domain.toLowerCase();
      if (!name.includes(".")) throw badRequest();
      const added = await database.withOrganization(membership, ({ domains }) => domains.add({ domain: name, txtToken: newToken() }));
      log("sso.domain_added", { requestId, organizationId: membership.organizationPublicId, actor, domain: name });
      return present(added);
    },

    async verify({ membership, domainId, actor }, requestId) {
      const found = await database.withOrganization(membership, ({ domains }) => domains.find(domainId));
      if (!found) throw notFound();
      const status = await hasRecord(found) ? "verified" : "pending";
      let result;
      try {
        result = await database.withOrganization(membership, ({ domains }) => domains.setStatus(domainId, status));
      } catch (error) {
        // The unique index: another organization holds this domain (SC-SSO-1.5).
        if (error?.code === "23505") throw taken();
        throw error;
      }
      if (status === "verified" && found.status !== "verified") {
        log("sso.domain_verified", { requestId, organizationId: membership.organizationPublicId, actor, domain: found.domain });
        notifyOwners(membership, `The email domain ${found.domain} was verified for single sign-on.`, requestId);
      }
      return present(result);
    },

    // Whether the organization still holds the domain. There's no scheduler yet,
    // so the weekly check (SC-SSO-1.5) runs at the first sign-in after a week.
    async isVerified(context, domain) {
      const found = await database.withOrganization(context, ({ domains }) => domains.findVerified(domain));
      if (!found || !found.checkDue) return Boolean(found);
      const status = await hasRecord(found) ? "verified" : "pending";
      await database.withOrganization(context, ({ domains }) => domains.setStatus(found.publicId, status));
      if (status === "pending") log("sso.domain_lapsed", { domain });
      return status === "verified";
    },
  };
}
