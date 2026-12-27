// Every job the API can ask for: its queue, and its arguments. An argument is
// always the ID of a row that records the request, so a job can't carry a token,
// an amount or an address (SC-X.10, SC-X.14). The worker checks the same rules.
export const jobs = Object.freeze({
  "general.send_invoice": { queue: "general", ids: ["send_id"] },
  "general.render_pdf": { queue: "general", ids: ["pdf_id"] },
  "general.send_reminder": { queue: "general", ids: ["message_id"] },
  "general.run_report": { queue: "general", ids: ["run_id"] },
  "general.run_export": { queue: "general", ids: ["export_id"] },
});
