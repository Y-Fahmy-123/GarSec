// Decides what an uploaded image is by reading all of it (SC-ATT-1.1), never by its
// name or Content-Type. What is kept is built again from the parts that make up the
// picture. Comments, camera data and anything else that a file could hide, such as
// a second file format, is left behind.
import { crc32 } from "node:zlib";

const MAX_SIDE = 4096;
const MAX_PIXELS = 8_000_000;
const PNG_START = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_PARTS = new Set(["IHDR", "PLTE", "tRNS", "IDAT", "IEND"]);

const fits = (width, height) => width > 0 && height > 0 && width <= MAX_SIDE && height <= MAX_SIDE && width * height <= MAX_PIXELS;

function rebuildPng(bytes) {
  const kept = [PNG_START];
  const seen = new Set();
  for (let at = PNG_START.length; at + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(at);
    const end = at + 12 + length;
    if (end > bytes.length) return null;
    const type = bytes.toString("latin1", at + 4, at + 8);
    if (bytes.readUInt32BE(end - 4) !== crc32(bytes.subarray(at + 4, end - 4))) return null;
    if ((type === "IHDR") !== (seen.size === 0)) return null; // first, and once
    if (type === "IHDR" && (length !== 13 || !fits(bytes.readUInt32BE(at + 8), bytes.readUInt32BE(at + 12)))) return null;
    seen.add(type);
    if (PNG_PARTS.has(type)) kept.push(bytes.subarray(at, end));
    // An unknown part that a reader may not ignore: not a PNG we understand.
    else if (type[0] === type[0].toUpperCase()) return null;
    if (type === "IEND") return end === bytes.length && length === 0 && seen.has("IDAT") ? Buffer.concat(kept) : null;
    at = end;
  }
  return null;
}

// Frame headers of the three kinds that browsers draw: baseline, extended, progressive.
const JPEG_FRAMES = new Set([0xc0, 0xc1, 0xc2]);
const JPEG_TABLES = new Set([0xc4, 0xdb, 0xdd]);

function rebuildJpeg(bytes) {
  const kept = [bytes.subarray(0, 2)];
  let frames = 0;
  let scans = 0;
  for (let at = 2; at + 2 <= bytes.length;) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1];
    if (marker === 0xd9) return at + 2 === bytes.length && frames === 1 && scans > 0 ? Buffer.concat([...kept, bytes.subarray(at)]) : null;
    if (at + 4 > bytes.length) return null;
    const length = bytes.readUInt16BE(at + 2);
    let end = at + 2 + length;
    if (length < 2 || end > bytes.length) return null;
    const isAdobe = marker === 0xee && bytes.toString("latin1", at + 4, at + 9) === "Adobe" && length === 14; // how its colours are stored
    if (JPEG_FRAMES.has(marker)) {
      frames += 1;
      if (length < 8 || !fits(bytes.readUInt16BE(at + 7), bytes.readUInt16BE(at + 5))) return null;
    } else if (marker === 0xda) {
      if (frames !== 1) return null;
      scans += 1;
      // The picture's data goes on until a marker that isn't part of it.
      while (end + 1 < bytes.length && !(bytes[end] === 0xff && bytes[end + 1] !== 0 && !(bytes[end + 1] >= 0xd0 && bytes[end + 1] <= 0xd7))) end += 1;
    } else if (!JPEG_TABLES.has(marker) && !isAdobe) {
      if ((marker < 0xe0 || marker > 0xef) && marker !== 0xfe) return null;
      at = end; // camera data, comments and the like
      continue;
    }
    kept.push(bytes.subarray(at, end));
    at = end;
  }
  return null;
}

// Resolves to { type, bytes }, or null if it's neither.
export function readImage(bytes) {
  if (bytes.subarray(0, PNG_START.length).equals(PNG_START)) {
    const png = rebuildPng(bytes);
    return png && { type: "image/png", bytes: png };
  }
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    const jpeg = rebuildJpeg(bytes);
    return jpeg && { type: "image/jpeg", bytes: jpeg };
  }
  return null;
}
