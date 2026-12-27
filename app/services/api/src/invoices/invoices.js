// Invoices: drafts (INV-1), search (INV-3), bulk actions (INV-4) and voiding
// (INV-5). Status, number, totals and payment fields are only ever set here or
// in the database, never from a request (SC-INV-1.2).
import { presentCustomer } from "../customers/customers.js";
import { badRequest, conflict, notFound } from "../errors.js";
import { beingSent } from "./sending.js";
import { calculateTotals } from "./totals.js";

// Bulk actions, and the operation whose rules each one follows.
const BULK_ACTIONS = Object.freeze({ send: "sendInvoice", void: "voidInvoice", remind: "sendReminder" });

const notDraft = () => conflict("invoice_not_draft", "Only a draft invoice can be changed.");
const notVoidable = () => conflict("invoice_not_voidable", "This invoice can't be voided. If it has payments, issue a credit note instead.");

function expandedCustomer(invoice) {
  if (invoice.customerPublicId) {
    return presentCustomer({
      publicId: invoice.customerPublicId, name: invoice.customerName, email: invoice.customerEmail, phone: invoice.customerPhone,
      address: invoice.customerAddress, taxId: invoice.customerTaxId, creditBalance: invoice.customerCreditBalance,
      createdAt: invoice.customerCreatedAt,
    });
  }
  // Deleted: an issued invoice still knows these two (SC-CUS-1.2).
  return invoice.retainedName ? { name: invoice.retainedName, taxId: invoice.retainedTaxId ?? undefined } : null;
}

// Every field an invoice has in an answer (SC-X.6, SC-INV-3.2).
function present(invoice, { expand = [], lineItems } = {}) {
  const [total, paid, credited] = [invoice.total, invoice.amountPaid, invoice.amountCredited].map(Number);
  return {
    id: invoice.publicId,
    number: invoice.number,
    customerId: invoice.customerPublicId ?? undefined,
    customer: expand.includes("customer") ? expandedCustomer(invoice) : undefined,
    createdBy: expand.includes("createdBy")
      ? { id: invoice.creatorPublicId, displayName: invoice.creatorDisplayName } : invoice.creatorPublicId,
    status: invoice.status,
    currency: invoice.currency,
    subtotal: Number(invoice.subtotal),
    tax: Number(invoice.tax),
    // Set when the invoice is sent. Until then its tax isn't known.
    taxRate: invoice.taxRate == null ? undefined : String(Number(invoice.taxRate)),
    taxJurisdiction: invoice.taxJurisdiction ?? undefined,
    total,
    amountPaid: paid,
    amountCredited: credited,
    amountDue: invoice.status === "void" ? 0 : Math.max(0, total - paid - credited),
    dueDate: invoice.dueDate,
    notes: invoice.notes ?? undefined,
    lineItems: lineItems?.map(({ description, quantity, unitAmount }) => (
      { description, quantity: Number(quantity), unitAmount: Number(unitAmount) })),
    // Why the last send didn't go out.
    sendError: invoice.sendError ?? undefined,
    createdAt: invoice.createdAt,
  };
}

// `taxRate`: hundredths of a percent. It's 0 for drafts, because a tax amount is
// never guessed: the worker asks the tax provider when the invoice is sent.
// `payPage` ends the checkout of an invoice that is voided (SC-PAY-1.3).
export function createInvoices({ database, payPage, log, taxRate = 0 }) {
  const record = (event, { membership, actor }, fields, requestId) =>
    log(event, { requestId, organizationId: membership.organizationPublicId, actor, ...fields });

  async function read({ invoices }, invoiceId, expand) {
    const invoice = await invoices.find(invoiceId);
    if (!invoice) throw notFound();
    return present(invoice, { expand, lineItems: await invoices.lineItems(invoice.id) });
  }

  // PostgreSQL has no year 0, though the contract's date format does.
  function amountsOf({ dueDate, lineItems }) {
    if (dueDate.startsWith("0000")) throw badRequest();
    return calculateTotals(lineItems, taxRate);
  }

  return {
    // Without line items: 100 invoices could have 20,000 of them (SC-X.17).
    list: ({ membership, filters: { expand, ...filters } }) => database.withOrganization(membership, async ({ invoices }) => {
      if (filters.cursor && !await invoices.find(filters.cursor)) throw badRequest();
      return (await invoices.list(filters)).map((invoice) => present(invoice, { expand }));
    }),

    get: ({ membership, invoiceId, expand }) =>
      database.withOrganization(membership, (repositories) => read(repositories, invoiceId, expand)),

    async create({ membership, fields, creator }, requestId) {
      const amounts = amountsOf(fields);
      const invoice = await database.withOrganization(membership, async (repositories) => {
        const { customers, invoices } = repositories;
        // Another organization's customer looks like one that doesn't exist.
        const customer = await customers.hold(fields.customerId);
        if (!customer) throw badRequest();
        const { id, publicId } = await invoices.create({
          customerId: customer.id, dueDate: fields.dueDate, notes: fields.notes, ...amounts, createdBy: creator.id });
        await invoices.replaceLineItems(id, fields.lineItems);
        return read(repositories, publicId);
      });
      record("invoice.created", { membership, actor: creator.publicId }, { target: invoice.id }, requestId);
      return invoice;
    },

    async update({ membership, invoiceId, fields, actor }, requestId) {
      const amounts = amountsOf(fields);
      const invoice = await database.withOrganization(membership, async (repositories) => {
        const { customers, invoices, sends } = repositories;
        // Customer first, like deleteCustomer, so the two can't block each other.
        const customer = await customers.hold(fields.customerId);
        const current = await invoices.lock(invoiceId);
        if (!current) throw notFound();
        if (current.status !== "draft") throw notDraft();
        // What goes out must be what was approved.
        if (await sends.active(current.id)) throw beingSent();
        if (!customer) throw badRequest();
        await invoices.updateDraft(current.id, { customerId: customer.id, dueDate: fields.dueDate, notes: fields.notes, ...amounts });
        await invoices.replaceLineItems(current.id, fields.lineItems);
        return read(repositories, invoiceId);
      });
      record("invoice.updated", { membership, actor }, { target: invoice.id }, requestId);
      return invoice;
    },

    async void({ membership, invoiceId, actor }, requestId) {
      let afterCommit;
      const invoice = await database.withOrganization(membership, async (repositories) => {
        const current = await repositories.invoices.lock(invoiceId);
        if (!current) throw notFound();
        if (!await repositories.invoices.void(current.id)) throw notVoidable();
        afterCommit = await payPage.close(repositories, current.id, { requestId, target: invoiceId });
        return read(repositories, invoiceId);
      });
      afterCommit();
      record("invoice.voided", { membership, actor }, { target: invoice.id }, requestId);
      return invoice;
    },

    // Each ID is looked up in this organization and put to the policy on its
    // own (SC-INV-4.1). `allows` comes from the authorization middleware. One
    // transaction, so an error leaves nothing half done.
    async bulk({ membership, action, invoiceIds, allows, actor }, requestId) {
      const outcomes = new Map();
      const afterCommit = [];
      await database.withOrganization(membership, async (repositories) => {
        const { invoices } = repositories;
        // In one order, so two bulk requests can't block each other.
        for (const invoiceId of [...invoiceIds].sort()) {
          const invoice = await allows(BULK_ACTIONS[action]) ? await invoices.lock(invoiceId) : null;
          if (!invoice) outcomes.set(invoiceId, "not_found");
          // Sending and reminding in bulk aren't built yet, so nothing is done.
          else if (action === "void" && await invoices.void(invoice.id)) {
            afterCommit.push(await payPage.close(repositories, invoice.id, { requestId, target: invoiceId }));
            outcomes.set(invoiceId, "done");
          } else outcomes.set(invoiceId, "rejected");
        }
      });
      afterCommit.forEach((tellProvider) => tellProvider());
      const results = invoiceIds.map((invoiceId) => ({ invoiceId, outcome: outcomes.get(invoiceId) }));
      const done = results.filter(({ outcome }) => outcome === "done").map(({ invoiceId }) => invoiceId);
      record("invoice.bulk_action", { membership, actor }, { action, requested: results.length, done }, requestId);
      return { results };
    },
  };
}
