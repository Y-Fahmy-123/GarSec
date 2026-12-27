// The file store, as far as the API may use it (ADR-007, ADR-011): it adds logos and
// receipts, deletes receipts, and signs links for downloads. A key is made of IDs from
// the database only, so nothing that a person typed can be part of one (SC-ATT-1.2).
import { OutboundError } from "../http/safe-client.js";
import { signedHeaders, signedLink } from "./signature.js";

export const LINK_SECONDS = 5 * 60;
const KINDS = new Set(["logos", "pdfs", "receipts", "reports", "exports"]);
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function keyOf({ kind, organization, id }) {
  if (!KINDS.has(kind) || !UUID.test(organization) || !UUID.test(id)) throw new TypeError("a file key is a kind and two IDs");
  return `${kind}/${organization}/${id}`;
}

// A download, whatever the browser would rather do (RFC 6266). A name with letters
// beyond ASCII is sent a second time, encoded, for browsers to prefer.
function disposition(name) {
  const plain = name.replace(/[^A-Za-z0-9._-]/g, "_");
  const encoded = encodeURIComponent(name).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${plain}"${/[^\x20-\x7e]/.test(name) ? `; filename*=UTF-8''${encoded}` : ""}`;
}

// `url`: where this service reaches the store. `publicUrl`: where browsers do.
export function createFileStore({ url, publicUrl, bucket, accessKey, secretKey }, http) {
  return {
    async put(file, body, type) {
      const target = `${url}/${bucket}/${keyOf(file)}`;
      const { status } = await http.request(target, {
        method: "PUT", body, headers: signedHeaders({ method: "PUT", target, body, headers: { "content-type": type }, accessKey, secretKey }) });
      if (status !== 200) throw new OutboundError(`files_answered_${status}`);
    },
    // Deleting one that is already gone is fine.
    async remove(file) {
      const target = `${url}/${bucket}/${keyOf(file)}`;
      const { status } = await http.request(target, { method: "DELETE", headers: signedHeaders({ method: "DELETE", target, accessKey, secretKey }) });
      if (status !== 204 && status !== 404) throw new OutboundError(`files_answered_${status}`);
    },
    // Check that the caller may see the file first: load its row through a tenant
    // repository. The browser saves the file and never shows it as a page.
    link: (file, { type, name, seconds = LINK_SECONDS }) => signedLink({
      target: `${publicUrl}/${bucket}/${keyOf(file)}`, seconds, accessKey, secretKey,
      parameters: {
        "response-content-disposition": disposition(name),
        "response-content-type": type, "response-cache-control": "private, no-store" },
    }),
  };
}
