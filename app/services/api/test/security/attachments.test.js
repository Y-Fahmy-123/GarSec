// Receipts and other documents on an invoice. TC-ATT-1.1 to 1.4 (T-TEN-22 to 24,
// AB-36 to 38, AB-58).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { cleanName } from "../../src/files/receipts.js";
import { chunk, header, JPEG, jpeg, pdf, pixels, PNG, png, segments } from "../support/images.js";
import { FILES, form, memoryStore, startWorld } from "../support/world.js";

let world, a, b, token, viewer, invoice;
before(async () => {
  world = await startWorld();
  ({ a, b } = await world.populate());
  [token, viewer] = [await world.signIn(a.accountant), await world.signIn(a.viewer)];
  invoice = await world.addInvoice(a);
});
after(() => world.close());

const post = (request, { org = a, id = invoice.id, as = token } = {}) => world.call("POST", `/v1/orgs/${org.id}/invoices/${id}/attachments`, { token: as, ...request });
const upload = (content, name = "receipt.pdf", type, options) => post(form([["file", name, content, type]]), options);
const get = (id, { org = a, as = viewer } = {}) => world.call("GET", `/v1/orgs/${org.id}/attachments/${id}`, { token: as });
const remove = (id, { org = a, as = token } = {}) => world.call("DELETE", `/v1/orgs/${org.id}/attachments/${id}`, { token: as });
const rowOf = async (id) => (await world.db.inspect("SELECT * FROM attachments WHERE public_id = $1", [id]))[0];
const rows = async () => (await world.db.inspect("SELECT 1 FROM attachments")).length;
const foreign = async () => (await upload(pdf(), "b.pdf", undefined, { org: b, id: (await world.addInvoice(b)).id, as: await world.signIn(b.owner) })).json.id;

test("the bytes decide the type, whatever the name and the request say (SC-ATT-1.1)", async () => {
  for (const [content, type, ending] of [[pdf(), "application/pdf", "pdf"], [PNG, "image/png", "png"], [JPEG, "image/jpeg", "jpg"]]) {
    for (const [name, claimed] of [["page.html", "text/html"], ["x.svg", "image/svg+xml"], ["evil.exe", "application/pdf"]]) {
      const res = await upload(content, name, claimed);
      assert.deepEqual([res.status, res.json.contentType, res.json.fileName, res.json.size, res.json.invoiceId], [201, type, `${name}.${ending}`, content.length, invoice.id]);
      const { file_id: file, content_type: stored } = await rowOf(res.json.id);
      assert.equal(stored, type);
      assert.deepEqual(world.stored.get(`/duebird/receipts/${a.id}/${file}`), { body: content, type });
    }
  }
});

test("anything else is refused, and nothing is stored (SC-ATT-1.1)", async () => {
  const html = "<html><script>alert(1)</script></html>";
  // A PDF with everything in its place, whose last lines are the comment of an empty ZIP.
  const cut = pdf().indexOf("startxref");
  const both = Buffer.concat([pdf().subarray(0, cut), Buffer.from("PK\x05\x06"), Buffer.alloc(16), Buffer.from([pdf().length - cut, 0]), pdf().subarray(cut)]);
  const start = pdf().toString("latin1");
  const [before, files] = [await rows(), world.stored.size];
  for (const [what, content] of Object.entries({
    "nothing": "", "HTML": html, "an SVG": '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>', "a GIF": "GIF89a\x01\x00\x01\x00\x00\x00\x00;",
    "a ZIP": Buffer.concat([Buffer.from("PK\x03\x04"), Buffer.alloc(30)]), "a program": Buffer.concat([Buffer.from("MZ"), Buffer.alloc(100)]),
    "a PNG with HTML after it": Buffer.concat([PNG, Buffer.from(html)]), "a JPEG that is also a PDF": Buffer.concat([JPEG, pdf()]), "a PNG that is also a PDF": Buffer.concat([PNG, pdf()]),
    "HTML before a PDF": Buffer.concat([Buffer.from(html), pdf()]), "a PDF's first line, then HTML": `%PDF-1.7\n${html}`, "a PDF with HTML after it": Buffer.concat([pdf(), Buffer.from(html)]),
    "a PDF cut short": pdf().subarray(0, -10), "a PDF whose table is elsewhere": start.replace(/startxref\n\d+/, "startxref\n3"), "a PDF whose table is past its end": start.replace(/startxref\n\d+/, "startxref\n99999"),
    "a PDF that is also a ZIP": both,
  })) for (const [name, type] of [["x.pdf", "application/pdf"], ["x.png", "image/png"]]) {
    const res = await upload(content, name, type);
    assert.deepEqual([res.status, res.json.code], [400, "unsupported_file"], what);
  }
  assert.deepEqual([await rows(), world.stored.size], [before, files]);
});

test("a photo keeps its picture and which way up it goes, and loses where it was taken", async () => {
  const where = "GPS 30.0444 31.2357";
  const tiff = Buffer.from("4d4d002a0000000800010112000300000001000600000000 0000".replace(" ", ""), "hex");
  const camera = Buffer.concat([Buffer.from("Exif\0\0"), tiff, Buffer.from(where)]);
  const part = Buffer.concat([Buffer.from([0xff, 0xe1, 0, camera.length + 2]), camera]);
  const { json } = await upload(jpeg(part, segments.comment(where), segments.tables, segments.frame(4032, 3024), segments.scan), "photo.jpg"); // 12 megapixels
  const { body } = world.stored.get(`/duebird/receipts/${a.id}/${(await rowOf(json.id)).file_id}`);
  assert.ok(!body.includes("GPS"));
  assert.ok(body.includes(tiff));
  assert.equal(body.length, jpeg(segments.tables, segments.frame(4032, 3024), segments.scan).length + 36);
});

test("at most 10 MiB", async () => {
  const filled = (size) => pdf("x".repeat(size - pdf().length));
  const largest = filled(10 * 1024 * 1024 - 7); // the offset in it takes 7 digits more
  assert.ok(largest.length <= 10 * 1024 * 1024 && largest.length > 10 * 1024 * 1024 - 20);
  assert.equal((await upload(largest)).status, 201);
  for (const size of [10 * 1024 * 1024 + 1, 11 * 1024 * 1024]) assert.equal((await upload(filled(size))).status, 400, String(size));
});

test("the form holds one file and nothing else", async () => {
  const before = await rows();
  const file = ["file", "x.pdf", pdf()];
  for (const [what, request] of Object.entries({
    "two files": form([file, file]), "another field": form([file, ["invoiceId", null, randomUUID()]]), "another name": form([["upload", "x.pdf", pdf()]]),
    "text instead of a file": form([["file", null, "%PDF-1.7"]]), "no form": { body: pdf(), headers: { "content-type": "application/pdf" } },
    "a form without its boundary": { ...form([file]), headers: { "content-type": "multipart/form-data" } }, "another boundary": { ...form([file]), headers: { "content-type": "multipart/form-data; boundary=other" } },
    "nothing": {}, "JSON": { body: { file: "x" } }, "an address": { body: "file=x", headers: { "content-type": "application/x-www-form-urlencoded" } },
  })) assert.equal((await post(request)).status, 400, what);
  assert.equal(await rows(), before);
});

test("the name is only for display: it's cleaned, and is no part of the key (SC-ATT-1.2)", async () => {
  for (const [name, shown] of [
    ["../../../etc/passwd", "passwd.pdf"], ["..\\..\\logos\\x.pdf", "x.pdf"], ["....", "attachment.pdf"], [".pdf", "attachment.pdf"], ["فاتورة يناير.pdf", "فاتورة يناير.pdf"],
    ["tab\there\u202Efdp.exe", "tabherefdp.exe.pdf"], ["INVOICE.PDF", "INVOICE.pdf"], ["a<b>c.pdf", "a b c.pdf"], [`${"n".repeat(500)}.pdf`, `${"n".repeat(150)}.pdf`],
  ]) {
    const { status, json } = await upload(pdf(), name);
    assert.deepEqual([status, json.fileName], [201, shown], name);
    const { file_id: file } = await rowOf(json.id);
    assert.ok(world.stored.has(`/duebird/receipts/${a.id}/${file}`));
    assert.notEqual(file, json.id);
  }
  // What a form can't carry as it is.
  assert.equal(cleanName('x"\r\nSet-Cookie: a=b\0.pdf', "application/pdf"), "x Set-Cookie a=b.pdf");
  assert.equal(cleanName("photo.jpeg", "image/jpeg"), "photo.jpeg");
});

test("two uploads of the same file have keys with nothing in common", async () => {
  const [one, two] = [await upload(pdf()), await upload(pdf())];
  const [first, second] = [(await rowOf(one.json.id)).file_id, (await rowOf(two.json.id)).file_id];
  assert.notEqual(first, second);
  for (const id of [first, second]) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab]/); // version 4: random
  assert.doesNotMatch(one.text + two.text, new RegExp(`${first}|${second}|receipts`)); // and no answer names them
});

test("a member gets a link that downloads the file, for 5 minutes (SC-ATT-1.3)", async () => {
  const { json } = await upload(pdf(), "فاتورة.pdf");
  const res = await get(json.id);
  assert.deepEqual([res.status, res.text, res.headers.get("x-content-type-options"), res.headers.get("cache-control")], [302, "", "nosniff", "no-store"]);
  const link = new URL(res.headers.get("location"));
  assert.equal(`${link.origin}${link.pathname}`, `${FILES}/duebird/receipts/${a.id}/${(await rowOf(json.id)).file_id}`);
  const read = (name) => link.searchParams.get(name);
  assert.deepEqual([read("response-content-disposition"), read("response-content-type"), read("X-Amz-Expires")],
    ["attachment; filename=\"______.pdf\"; filename*=UTF-8''%D9%81%D8%A7%D8%AA%D9%88%D8%B1%D8%A9.pdf", "application/pdf", "300"]);
});

test("another organization's file can't be reached by its ID, its key or anything like them (SC-ATT-1.3)", async () => {
  const id = await foreign();
  assert.equal((await get(id, { org: b, as: await world.signIn(b.viewer) })).status, 302); // control
  const { file_id: file } = await rowOf(id);
  const own = (await rowOf((await upload(pdf())).json.id)).file_id;
  const [last] = id.slice(-1);
  for (const guess of [id, file, own, `${id.slice(0, -1)}${last === "0" ? "1" : "0"}`, encodeURIComponent(`receipts/${b.id}/${file}`), encodeURIComponent(`../${b.id}/${file}`), randomUUID()]) {
    assert.equal((await get(guess)).status, 404, guess);
    assert.equal((await remove(guess)).status, 404, guess);
  }
  assert.equal((await get(id, { org: b })).status, 404); // nor through the other organization's address
  assert.equal((await upload(pdf(), "x.pdf", undefined, { id: (await world.addInvoice(b)).id })).status, 404);
  assert.ok(world.stored.has(`/duebird/receipts/${b.id}/${file}`));
});

test("deleting removes the file too, and a deletion that was cut short can be finished", async () => {
  const { json: { id } } = await upload(pdf());
  const key = `/duebird/receipts/${a.id}/${(await rowOf(id)).file_id}`;
  world.state.filesFail = true;
  try {
    assert.equal((await remove(id)).status, 503);
  } finally {
    world.state.filesFail = false;
  }
  assert.equal((await get(id)).status, 404); // already closed to everyone
  assert.ok(world.stored.has(key));
  assert.equal((await remove(id)).status, 204);
  assert.deepEqual([world.stored.has(key), await rowOf(id), (await remove(id)).status], [false, undefined, 404]);
});

test("if the file store is down, there is no row either", async () => {
  const before = await rows();
  world.state.filesFail = true;
  try {
    assert.equal((await upload(pdf())).status, 503);
  } finally {
    world.state.filesFail = false;
  }
  assert.equal(await rows(), before);
});

test("an organization uploads 10 files an hour, whoever and wherever its people are", async () => {
  const limited = await startWorld({ rateLimitStore: memoryStore(), trustedProxies: ["127.0.0.1"] });
  try {
    const { json: { id } } = await limited.signUp({ email: "o@x.test", organizationName: "X" });
    const org = { id, owner: "o@x.test" };
    await limited.join(id, org.owner, "p@x.test", "accountant");
    const { id: target } = await limited.addInvoice(org);
    const send = async (i) => (await limited.call("POST", `/v1/orgs/${id}/invoices/${target}/attachments`, {
      token: await limited.signIn(i % 2 ? org.owner : "p@x.test"), body: form([["file", "x.pdf", pdf()]]).body,
      headers: { ...form([]).headers, "x-forwarded-for": `198.51.100.${i}` } })).status;
    const answers = [];
    for (let i = 1; i <= 11; i += 1) answers.push(await send(i));
    assert.deepEqual(answers, [...Array(10).fill(201), 429]);
  } finally {
    await limited.close();
  }
});

test("the API's role can't change an attachment, or bring one back", async () => {
  const client = await world.db.pool.connect();
  try {
    for (const text of ["UPDATE attachments SET file_id = gen_random_uuid()", "UPDATE attachments SET content_type = 'image/png'", "UPDATE attachments SET organization_id = 1"]) {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.current_org', '1', true)", []);
      await assert.rejects(client.query(text, []), /permission denied/, text);
      await client.query("ROLLBACK");
    }
  } finally {
    client.release();
  }
});

test("no name, link or key is logged", () => {
  assert.doesNotMatch(JSON.stringify(world.logs), /X-Amz|receipts\/|passwd|INVOICE/);
});

// RA-003. This records a gap that was accepted: files aren't scanned (SC-ATT-1.4). The
// test plan wants the build to fail once the acceptance ends ("Known gaps" in
// security/test-plan/README.md). Then the risk is accepted again or fixed. Don't just
// move the date.
test("RA-003: a PDF with the harmless EICAR test file in it is accepted, while that risk is", async () => {
  const eicar = ["X5O!P%@AP[4\\PZX54(P^)7CC)7}$", "EICAR-STANDARD", "-ANTIVIRUS-TEST-FILE!$H+H*"].join(""); // in parts, or scanners stop at this file
  assert.equal((await upload(pdf(eicar))).status, 201);
  const register = await readFile(new URL("../../../../../security/risk-register.md", import.meta.url), "utf8");
  const [entry] = /### RA-003 [\s\S]*?(?=\n### |$)/.exec(register);
  assert.match(entry, /\| Status \| Active \|/);
  const [, expires] = /\| Expires on \| (\d{4}-\d\d-\d\d)/.exec(entry);
  assert.ok(new Date().toISOString().slice(0, 10) <= expires, `the acceptance of RA-003 ended on ${expires}`);
});

test("a picture larger than any camera's is refused", async () => {
  assert.equal((await upload(png(header(16_385, 1), pixels, chunk("IEND")), "x.png")).status, 400);
  assert.equal((await upload(png(header(12_000, 12_000), pixels, chunk("IEND")), "x.png")).status, 400);
});
