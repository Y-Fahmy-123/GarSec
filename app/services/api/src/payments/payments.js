// The organization's payments, as the payment event handler and worker-money recorded them.
import { badRequest } from "../errors.js";

const present = ({ publicId, invoicePublicId, amount, amountRefunded, currency, status, createdAt }) => (
  { id: publicId, invoiceId: invoicePublicId, amount: Number(amount), amountRefunded: Number(amountRefunded), currency, status, createdAt });

export const createPayments = ({ database }) => ({
  list: ({ membership, filters }) => database.withOrganization(membership, async ({ payments }) => {
    if (filters.cursor && !await payments.find(filters.cursor)) throw badRequest();
    return (await payments.list(filters)).map(present);
  }),
});
