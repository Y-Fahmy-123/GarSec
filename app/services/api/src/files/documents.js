// Logos and invoice PDFs (PDF-1). A file is always reached through its row, loaded
// inside its organization; nobody gives or gets a storage key (SC-ATT-1.3).
import { randomUUID } from "node:crypto";
import { ApiError, conflict, notFound } from "../errors.js";
import { describeError } from "../log.js";
import { readImage } from "./images.js";

const ISSUED = new Set(["sent", "partially_paid", "paid"]);

export function createDocuments({ database, files, jobs, log }) {
  // Runs inside the caller's transaction, after it has checked who may see the
  // invoice. Returns what to do after the commit, which resolves to a link, or to
  // null while the worker is still making the PDF.
  async function prepare({ pdfs, organization }, invoice, requestId) {
    const pdf = await pdfs.current(invoice.id);
    const { publicId } = await organization.get();
    if (pdf?.status === "ready") {
      const link = files.link({ kind: "pdfs", organization: publicId, id: pdf.publicId }, { type: "application/pdf", name: `${invoice.number}.pdf` });
      return async () => link;
    }
    // Null if another request was first. Then that one publishes the job.
    const asked = pdf ? null : await pdfs.create(invoice.id);
    return async () => {
      if (asked) {
        log("invoice.pdf_requested", { requestId, organizationId: publicId, pdfId: asked.publicId });
        await jobs.publish("general.render_pdf", { pdf_id: asked.publicId })
          .catch((error) => log("jobs.publish_failed", { requestId, pdfId: asked.publicId, ...describeError(error) }));
      }
      return null;
    };
  }

  return {
    prepare,

    async invoicePdf({ membership, invoiceId }, requestId) {
      const finish = await database.withOrganization(membership, async (repositories) => {
        const invoice = await repositories.invoices.find(invoiceId);
        if (!invoice) throw notFound();
        // A draft has no tax yet, and a void invoice asks for nothing.
        if (!ISSUED.has(invoice.status)) throw conflict("invoice_not_issued", "Only an invoice that was sent, and isn't void, has a PDF.");
        return prepare(repositories, invoice, requestId);
      });
      return finish();
    },

    async uploadLogo({ membership, bytes, actor }, requestId) {
      const image = Buffer.isBuffer(bytes) ? readImage(bytes) : null;
      if (!image) throw new ApiError(400, "unsupported_image", "The logo must be a PNG or JPEG image, up to 4096 pixels on each side.");
      const id = randomUUID();
      // The file first: a row never names a file that isn't there.
      await files.put({ kind: "logos", organization: membership.organizationPublicId, id }, image.bytes, image.type);
      await database.withOrganization(membership, ({ organization }) => organization.setLogo({ id, type: image.type }));
      log("org.updated", { requestId, organizationId: membership.organizationPublicId, actor, change: "logo" });
    },

    // Undefined if there is none.
    logoLink: ({ publicId, logoId, logoType }) => (logoId ? files.link(
      { kind: "logos", organization: publicId, id: logoId }, { type: logoType, name: `logo.${logoType === "image/png" ? "png" : "jpg"}` }) : undefined),
  };
}
