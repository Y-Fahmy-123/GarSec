// The organization's plan, its credit, and the referrals that earn it (REF-1). Credit is a
// balance: nothing is charged in v1.0. The database adds it, in credit_referral of
// migration 010.

const MONTHLY_PRICE = { starter: 0, business: 2900 }; // minor units of USD

// The same day next month as the organization was created on, or that month's last day.
export function nextRenewal(createdAt, now = new Date()) {
  for (let months = 1; ; months += 1) {
    const day = new Date(Date.UTC(createdAt.getUTCFullYear(), createdAt.getUTCMonth() + months + 1, 0));
    day.setUTCDate(Math.min(createdAt.getUTCDate(), day.getUTCDate()));
    if (day > now) return day.toISOString().slice(0, 10);
  }
}

export const createAccount = ({ database, appUrl }) => ({
  get: ({ membership }) => database.withOrganization(membership, async ({ organization }) => {
    const { plan, creditBalance, createdAt } = await organization.account();
    return { plan, monthlyPrice: MONTHLY_PRICE[plan], creditBalance: Number(creditBalance), nextRenewal: nextRenewal(createdAt) };
  }),
  // How many, never which: a referred organization didn't agree to be named.
  referrals: ({ membership }) => database.withOrganization(membership, async ({ organization }) => {
    const { referralCode, referredOrganizations, creditEarned } = await organization.account();
    return { referralLink: `${appUrl}/signup?ref=${referralCode}`, referredOrganizations: Number(referredOrganizations), creditEarned: Number(creditEarned) };
  }),
});
