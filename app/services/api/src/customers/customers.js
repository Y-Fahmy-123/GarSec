// The people and businesses an organization bills (CUS-1).
import { badRequest, notFound } from "../errors.js";
import { beingSent } from "../invoices/sending.js";

// Every field a customer has in an answer (SC-X.6). Empty ones are left out.
export const presentCustomer = (customer) => ({
  id: customer.publicId,
  name: customer.name,
  email: customer.email ?? undefined,
  phone: customer.phone ?? undefined,
  address: customer.address ?? undefined,
  taxId: customer.taxId ?? undefined,
  creditBalance: Number(customer.creditBalance),
  createdAt: customer.createdAt,
});

export function createCustomers({ database, log }) {
  const record = (event, { membership, actor }, target, requestId) =>
    log(event, { requestId, organizationId: membership.organizationPublicId, actor, target });

  return {
    list: ({ membership, filters }) => database.withOrganization(membership, async ({ customers }) => {
      if (filters.cursor && !await customers.find(filters.cursor)) throw badRequest();
      return (await customers.list(filters)).map(presentCustomer);
    }),

    async get({ membership, customerId }) {
      const customer = await database.withOrganization(membership, ({ customers }) => customers.find(customerId));
      if (!customer) throw notFound();
      return presentCustomer(customer);
    },

    async create({ membership, fields, actor }, requestId) {
      const customer = await database.withOrganization(membership, ({ customers }) => customers.create(fields));
      record("customer.created", { membership, actor }, customer.publicId, requestId);
      return presentCustomer(customer);
    },

    async update({ membership, customerId, fields, actor }, requestId) {
      const customer = await database.withOrganization(membership, ({ customers }) => customers.update(customerId, fields));
      if (!customer) throw notFound();
      record("customer.updated", { membership, actor }, customer.publicId, requestId);
      return presentCustomer(customer);
    },

    async remove({ membership, customerId, actor }, requestId) {
      await database.withOrganization(membership, async ({ customers }) => {
        const removed = await customers.remove(customerId);
        if (!removed) throw notFound();
        if (removed === "sending") throw beingSent();
      });
      record("customer.deleted", { membership, actor }, customerId, requestId);
    },
  };
}
