// Decides what an uploaded image is by reading all of it (SC-ATT-1.1), never by its
// name or Content-Type. What is kept is built again from the parts that make up the
// picture. Comments, camera data and anything else that a file could hide, such as
// a second file format, is left behind.
import { crc32 } from "node:zlib";

const LOGO = { side: 4096, pixels: 8_000_000 };
const PNG_START = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_PARTS = new Set(["IHDR", "PLTE", "tRNS", "IDAT", "IEND"]);

const fits = (width, height, max) => width > 0 && height > 0 && width <= max.side && height <= max.side && width * height <= max.pixels;

function rebuildPng(bytes, max) {
  const kept = [PNG_START];
  const seen = new Set();
  for (let at = PNG_START.length; at + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(at);
    const end = at + 12 + length;
    if (end > bytes.length) return null;
    const type = bytes.toString("latin1", at + 4, at + 8);
    if (bytes.readUInt32BE(end - 4) !== crc32(bytes.subarray(at + 4, end - 4))) return null;
    if ((type === "IHDR") !== (seen.size === 0)) return null; // first, and once
    if (type === "IHDR" && (length !== 13 || !fits(bytes.readUInt32BE(at + 8), bytes.readUInt32BE(at + 12), max))) return null;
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

// Which way up a phone held the picture, 1 to 8, from the camera data. 1 if it isn't there.
function orientationIn(data) {
  if (data.length < 14 || data.toString("latin1", 0, 6) !== "Exif\0\0") return 1;
  const tiff = data.subarray(6);
  const order = tiff.toString("latin1", 0, 2);
  if (order !== "II" && order !== "MM") return 1;
  const read = (size, at) => (at + size > tiff.length ? 0 : tiff[`readUInt${size * 8}${order === "II" ? "LE" : "BE"}`](at));
  const start = read(4, 4);
  for (let i = 0; i < Math.min(read(2, start), 100); i += 1) {
    const entry = start + 2 + i * 12;
    if (read(2, entry) === 0x0112) return read(2, entry + 8) >= 1 && read(2, entry + 8) <= 8 ? read(2, entry + 8) : 1;
  }
  return 1;
}
// Camera data that says that one thing.
const cameraData = (orientation) => Buffer.concat([
  Buffer.from("ffe10022457869660000", "hex"), Buffer.from("4d4d002a00000008000101120003000000010000000000000000", "hex").fill(orientation, 19, 20)]);

function rebuildJpeg(bytes, max) {
  const kept = [bytes.subarray(0, 2)];
  let frames = 0;
  let scans = 0;
  let orientation = 1;
  for (let at = 2; at + 2 <= bytes.length;) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1];
    if (marker === 0xd9) {
      if (at + 2 !== bytes.length || frames !== 1 || scans === 0) return null;
      // Without it, most photos of a receipt would lie on their side.
      if (orientation !== 1) kept.splice(1, 0, cameraData(orientation));
      return Buffer.concat([...kept, bytes.subarray(at)]);
    }
    if (at + 4 > bytes.length) return null;
    const length = bytes.readUInt16BE(at + 2);
    let end = at + 2 + length;
    if (length < 2 || end > bytes.length) return null;
    const isAdobe = marker === 0xee && bytes.toString("latin1", at + 4, at + 9) === "Adobe" && length === 14; // how its colours are stored
    if (JPEG_FRAMES.has(marker)) {
      frames += 1;
      if (length < 8 || !fits(bytes.readUInt16BE(at + 7), bytes.readUInt16BE(at + 5), max)) return null;
    } else if (marker === 0xda) {
      if (frames !== 1) return null;
      scans += 1;
      // The picture's data goes on until a marker that isn't part of it.
      while (end + 1 < bytes.length && !(bytes[end] === 0xff && bytes[end + 1] !== 0 && !(bytes[end + 1] >= 0xd0 && bytes[end + 1] <= 0xd7))) end += 1;
    } else if (!JPEG_TABLES.has(marker) && !isAdobe) {
      if ((marker < 0xe0 || marker > 0xef) && marker !== 0xfe) return null;
      if (marker === 0xe1 && orientation === 1) orientation = orientationIn(bytes.subarray(at + 4, end));
      at = end; // camera data, comments and the like
      continue;
    }
    kept.push(bytes.subarray(at, end));
    at = end;
  }
  return null;
}

// Returns { type, bytes }, or null if it's neither, or larger than `max`.
export function readImage(bytes, max = LOGO) {
  if (bytes.subarray(0, PNG_START.length).equals(PNG_START)) {
    const png = rebuildPng(bytes, max);
    return png && { type: "image/png", bytes: png };
  }
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    const jpeg = rebuildJpeg(bytes, max);
    return jpeg && { type: "image/jpeg", bytes: jpeg };
  }
  return null;
}
