// Small real images, and the parts to build bad ones from.
import { crc32, deflateSync } from "node:zlib";

export function chunk(type, data = Buffer.alloc(0)) {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
  length.writeUInt32BE(data.length);
  sum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, sum]);
}
export const PNG_START = Buffer.from("89504e470d0a1a0a", "hex");
export function header(width = 1, height = 1) {
  const data = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 8, 2, 0, 0, 0]);
  data.writeUInt32BE(width, 0);
  data.writeUInt32BE(height, 4);
  return chunk("IHDR", data);
}
export const pixels = chunk("IDAT", deflateSync(Buffer.from([0, 31, 78, 121])));
export const png = (...parts) => Buffer.concat([PNG_START, ...parts]);
export const PNG = png(header(), pixels, chunk("IEND"));

// A 1x1 JPEG, taken apart: [marker, data] pairs. `scan` is the picture itself.
const segment = (marker, data) => Buffer.concat([Buffer.from([0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 0xff]), data]);
export const segments = {
  jfif: segment(0xe0, Buffer.from("4a46494600010100000100010000", "hex")),
  tables: Buffer.concat([segment(0xdb, Buffer.concat([Buffer.from([0]), Buffer.alloc(64, 1)])),
    segment(0xc4, Buffer.from("000001010101010101000000000000000000010203040506070809".padEnd(56, "0").slice(0, 56), "hex"))]),
  frame: (width = 1, height = 1, marker = 0xc0) => segment(marker, Buffer.from([8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0])),
  scan: Buffer.concat([segment(0xda, Buffer.from([1, 1, 0, 0, 63, 0])), Buffer.from([0x54, 0xff, 0x00, 0x3f])]),
  comment: (text) => segment(0xfe, Buffer.from(text)),
  camera: (text) => segment(0xe1, Buffer.from(`Exif\0\0${text}`)),
};
export const jpeg = (...parts) => Buffer.concat([Buffer.from([0xff, 0xd8]), ...parts, Buffer.from([0xff, 0xd9])]);
export const JPEG = jpeg(segments.tables, segments.frame(), segments.scan);

// The smallest PDF with everything in its place. `extra` goes inside, in a comment.
export function pdf(extra = "") {
  const start = `%PDF-1.7\n%${extra}\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n`;
  return Buffer.from(`${start}xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 3 /Root 1 0 R >>\nstartxref\n${start.length}\n%%EOF\n`, "latin1");
}
