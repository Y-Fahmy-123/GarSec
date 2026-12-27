// Receipts and other documents on an invoice (ATT-1). A file is only reached through its
// row, loaded inside its organization; no storage key is accepted or given out
// (SC-ATT-1.3). Files aren't scanned for malware: RA-003 in security/risk-register.md.
import { randomUUID } from "node:crypto";
import { ApiError, badRequest, notFound } from "../errors.js";
import { describeError } from "../log.js";
import { cleanName, MAX_BYTES, readReceipt } from "./receipts.js";

export const MAX_UPLOAD_BYTES = MAX_BYTES + 16 * 1024; // the file, and the form around it

// The one part of the form that the contract names. Anything else is refused.
async function fileIn(form, contentType) {
  if (!Buffer.isBuffer(form) || !/^multipart\/form-data\s*;/i.test(contentType ?? "")) throw badRequest();
  const parts = await new Response(form, { headers: { "content-type": contentType } }).formData()
    .then((data) => [...data], () => { throw badRequest(); });
  if (parts.length !== 1 || parts[0][0] !== "file" || typeof parts[0][1] === "string") throw badRequest();
  const [[, file]] = parts;
  return { name: file.name, bytes: Buffer.from(await file.arrayBuffer()) };
}

export function createAttachments({ database, files, log }) {
  const present = (invoiceId, { publicId, fileName, contentType, size, createdAt }) => ({ id: publicId, invoiceId, fileName, contentType, size, createdAt });
  const placeOf = (membership, fileId) => ({ kind: "receipts", organization: membership.organizationPublicId, id: fileId });

  return {
    async upload({ membership, invoiceId, form, contentType, uploader }, requestId) {
      const { name, bytes } = await fileIn(form, contentType);
      const receipt = readReceipt(bytes);
      if (!receipt) throw new ApiError(400, "unsupported_file", "The file must be a JPEG, PNG or PDF of at most 10 MB.");
      const about = { requestId, organizationId: membership.organizationPublicId, actor: uploader.publicId, target: invoiceId };
      const invoice = await database.withOrganization(membership, ({ invoices }) => invoices.find(invoiceId));
      if (!invoice) throw notFound();

      // The file first: a row never names a file that isn't there.
      const place = placeOf(membership, randomUUID());
      await files.put(place, receipt.bytes, receipt.type);
      let row;
      try {
        row = await database.withOrganization(membership, ({ attachments }) => attachments.add({
          invoiceId: invoice.id, fileId: place.id, fileName: cleanName(name, receipt.type), contentType: receipt.type,
          size: receipt.bytes.length, uploadedBy: uploader.id }));
      } catch (error) {
        await files.remove(place).catch((failure) => log("attachment.file_left_behind", { ...about, fileId: place.id, ...describeError(failure) }));
        throw error;
      }
      log("attachment.uploaded", { ...about, attachmentId: row.publicId, type: receipt.type, size: receipt.bytes.length });
      return present(invoiceId, row);
    },

    list: ({ membership, invoiceId, filters }) => database.withOrganization(membership, async ({ invoices, attachments }) => {
      const invoice = await invoices.find(invoiceId);
      if (!invoice) throw notFound();
      if (filters.cursor && !await attachments.find(filters.cursor)) throw badRequest();
      return (await attachments.list(invoice.id, filters)).map((row) => present(invoiceId, row));
    }),

    // A link to download it, for 5 minutes.
    async link({ membership, attachmentId }) {
      const found = await database.withOrganization(membership, ({ attachments }) => attachments.find(attachmentId));
      if (!found) throw notFound();
      return files.link(placeOf(membership, found.fileId), { type: found.contentType, name: found.fileName });
    },

    // From the first step on nobody can open it. If the file store is down, the answer is
    // a 503, and the same request finishes the job later.
    async remove({ membership, attachmentId, actor }, requestId) {
      const marked = await database.withOrganization(membership, ({ attachments }) => attachments.markDeleted(attachmentId));
      if (!marked) throw notFound();
      await files.remove(placeOf(membership, marked.fileId));
      await database.withOrganization(membership, ({ attachments }) => attachments.remove(attachmentId));
      log("attachment.deleted", { requestId, organizationId: membership.organizationPublicId, actor, target: attachmentId });
    },
  };
}
