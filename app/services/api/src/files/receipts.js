// Decides what an uploaded receipt is by reading it (SC-ATT-1.1), never by its name or
// the type the request claims. JPEG, PNG or PDF, and nothing that is something else too.
import { readImage } from "./images.js";

export const MAX_BYTES = 10 * 1024 * 1024;
// Photos of paper are larger than logos. Nothing here ever draws them.
const PHOTO = { side: 16_384, pixels: 100_000_000 };
const EXTENSIONS = { "image/jpeg": ["jpg", "jpeg"], "image/png": ["png"], "application/pdf": ["pdf"] };

// A ZIP file is read from its end, so one can hide behind any beginning. This finds the
// record that would make this one.
function isAlsoZip(bytes) {
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 0xffff); at -= 1) {
    if (bytes.readUInt32LE(at) === 0x06054b50 && at + 22 + bytes.readUInt16LE(at + 20) === bytes.length) return true;
  }
  return false;
}

// Starts and ends like a PDF, and the end points at its table of contents. What is in
// it isn't checked: that would be malware scanning, which is RA-003.
function isPdf(bytes) {
  if (!/^%PDF-[12]\.\d[\s%]/.test(bytes.toString("latin1", 0, 10))) return false;
  const [, offset] = /startxref\s+(\d{1,10})\s+%%EOF[\s\0]*$/.exec(bytes.toString("latin1", Math.max(0, bytes.length - 1024))) ?? [];
  if (!offset || Number(offset) >= bytes.length) return false;
  return /^\s*(?:xref\s|\d+\s+\d+\s+obj\b)/.test(bytes.toString("latin1", Number(offset), Number(offset) + 40)) && !isAlsoZip(bytes);
}

// Returns { type, bytes }, or null. Of a picture, only the picture is kept.
export function readReceipt(bytes) {
  if (bytes.length === 0 || bytes.length > MAX_BYTES) return null;
  return readImage(bytes, PHOTO) ?? (isPdf(bytes) ? { type: "application/pdf", bytes } : null);
}

// The name to show and to save under (SC-ATT-1.2): the last part of a path, without
// invisible or direction-changing characters, and always with an ending that fits what
// the file is. It's never part of a storage key.
export function cleanName(name, type) {
  const last = name.normalize("NFC").split(/[/\\]/).at(-1);
  const characters = [...last.replace(/\p{C}/gu, "").replace(/[<>:"|?*\p{Z}]+/gu, " ").replace(/[\s.]+$/, "")];
  const ending = EXTENSIONS[type].find((extension) => characters.join("").toLowerCase().endsWith(`.${extension}`));
  const stem = characters.slice(0, ending ? -ending.length - 1 : undefined).join("").replace(/^[\s.]+|[\s.]+$/g, "");
  return `${[...stem].slice(0, 150).join("") || "attachment"}.${ending ?? EXTENSIONS[type][0]}`;
}
