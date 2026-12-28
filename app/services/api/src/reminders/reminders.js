// Reminders of unpaid invoices: the schedule (REM-1), and sending one now (REM-2). The
// API authorizes and records each message, and the worker sends it from that row
// (app/services/worker/src/reminders.py). Reminders on the schedule are recorded by the
// database, in plan_reminder of migration 008.
import { ApiError, badRequest, conflict, notFound } from "../errors.js";
import { isPhone } from "../contract.js";
import { MAX_NEW_RECIPIENTS } from "../invoices/sending.js";
import { describeError } from "../log.js";

// For an organization in 24 hours (SC-REM-2.2, sensitive-flows.md). Also in plan_reminder.
export const MAX_SMS = 200;
const SMS_ALERT = 160; // support hears about it at 80%

const present = ({ enabled, daysAfterDue, channels }) => ({ enabled, daysAfterDue, channels });
const NONE = { enabled: false, daysAfterDue: [], channels: [] };

// The strict `email` format turned away addresses customers do use (long and new
// TLDs, tagged and sub-addressed local parts), so accept any local@domain shape here.
const looksLikeEmail = (value) => /^[^@]+@[^@]+$/.test(value);

// Who gets a message: the customer on each channel, and the extra people on the channel
// their address belongs to. Each address once, however it's written (SC-REM-2.1).
function messagesTo(invoice, channels, extraRecipients) {
  const addresses = { email: invoice.customerEmail, sms: invoice.customerPhone };
  const found = new Map();
  const add = (channel, recipient) => {
    const key = `${channel} ${recipient.toLowerCase()}`;
    if (!found.has(key)) found.set(key, { channel, recipient });
  };
  for (const channel of channels) {
    if (!addresses[channel]) {
      throw channel === "sms" ? conflict("customer_without_phone", "The invoice's customer needs a phone number first.")
        : conflict("customer_without_email", "The invoice's customer needs an email address first.");
    }
    add(channel, addresses[channel]);
  }
  for (const recipient of extraRecipients) {
    const channel = isPhone(recipient) ? "sms" : "email";
    if ((channel === "email" && !looksLikeEmail(recipient)) || !channels.includes(channel)) throw badRequest();
    add(channel, recipient);
  }
  return [...found.values()];
}

export function createReminders({ database, jobs, log }) {
  return {
    settings: ({ membership }) => database.withOrganization(membership, async ({ reminderSettings }) => present(await reminderSettings.get() ?? NONE)),

    // Replaces all of it: what isn't given is off or empty.
    async saveSettings({ membership, fields, actor }, requestId) {
      const wanted = { ...NONE, ...fields };
      wanted.daysAfterDue = [...new Set(wanted.daysAfterDue)].sort((a, b) => a - b);
      if (wanted.enabled && (wanted.daysAfterDue.length === 0 || wanted.channels.length === 0)) {
        throw new ApiError(400, "reminder_schedule_empty", "Choose at least one day and one channel, or turn reminders off.");
      }
      const saved = await database.withOrganization(membership, ({ reminderSettings }) => reminderSettings.save(wanted));
      log("reminders.settings_changed", { requestId, organizationId: membership.organizationPublicId, actor, ...present(saved) });
      return present(saved);
    },

    async send({ membership, invoiceId, fields: { channels, extraRecipients = [] }, sender }, requestId) {
      const about = { requestId, organizationId: membership.organizationPublicId, actor: sender.publicId, target: invoiceId };
      const refuse = (reason, fields, error) => {
        log("reminder.refused", { ...about, reason, ...fields });
        throw error;
      };
      const { messageIds, smsBefore, smsNow } = await database.withOrganization(membership, async ({ customers, invoices, sends, reminders }) => {
        const seen = await invoices.find(invoiceId);
        if (!seen) throw notFound();
        // Customer first, like every change to an invoice, so none block each other.
        if (seen.customerPublicId) await customers.hold(seen.customerPublicId);
        await invoices.lock(invoiceId);
        const invoice = await invoices.find(invoiceId);
        const isOwed = ["sent", "partially_paid"].includes(invoice.status)
          && Number(invoice.total) > Number(invoice.amountPaid) + Number(invoice.amountCredited);
        if (!isOwed) throw conflict("nothing_to_remind", "Only an invoice that was sent and isn't paid yet can have a reminder.");
        if (await reminders.active(invoice.id)) throw conflict("reminder_being_sent", "A reminder of this invoice is on its way. Try again in a minute.");
        const messages = messagesTo(invoice, channels, extraRecipients);
        const recipients = await sends.recipientsToday(messages.map(({ recipient }) => recipient));
        if (recipients > MAX_NEW_RECIPIENTS) {
          refuse("recipient_limit", { count: recipients }, new ApiError(429, "recipient_limit",
            `A new organization can write to ${MAX_NEW_RECIPIENTS} different addresses a day until one of its invoices is paid.`));
        }
        // Counted under the organization's lock, so requests at the same moment can't
        // pass the limit together.
        const wanted = messages.filter(({ channel }) => channel === "sms").length;
        const smsBefore = wanted ? await reminders.smsToday() : 0;
        if (wanted && smsBefore + wanted > MAX_SMS) {
          refuse("sms_limit", { alert: true, count: smsBefore }, conflict("sms_limit",
            `Your organization can send ${MAX_SMS} text messages in 24 hours. Email still works.`));
        }
        const messageIds = await reminders.request({ invoiceId: invoice.id, requestedBy: sender.id, messages });
        return { messageIds, smsBefore, smsNow: smsBefore + wanted };
      });
      log("reminder.requested", { ...about, messages: messageIds.length });
      if (smsBefore < SMS_ALERT && smsNow >= SMS_ALERT) log("reminder.sms_budget", { alert: true, ...about, count: smsNow, max: MAX_SMS });
      for (const id of messageIds) {
        await jobs.publish("general.send_reminder", { message_id: id })
          .catch((error) => log("jobs.publish_failed", { ...about, ...describeError(error) }));
      }
    },
  };
}
