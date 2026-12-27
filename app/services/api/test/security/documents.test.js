// Logos and invoice PDFs, from the API's side. TC-ATT-1.1 to 1.3 for logos,
// TC-PAY-1.2 for the payer's PDF, DT-04, TC-X.13 (T-TEN-22, T-TEN-23, T-TEN-31,
// T-TEN-32). Making the PDF is tested in services/worker and services/renderer.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { signedHeaders, signedLink } from "../../src/files/signature.js";
import { keyOf } from "../../src/files/store.js";
import { chunk, header, JPEG, jpeg, pixels, PNG, png, PNG_START, segments } from "../support/images.js";
import { FILES, startWorld } from "../support/world.js";

let world, a, b, owner, viewer;
before(async () => {
  world = await startWorld();
  ({ a, b } = await world.populate());
  [owner, viewer] = [await world.signIn(a.owner), await world.signIn(a.viewer)];
});
after(() => world.close());

const upload = (body, type = "image/png", token = owner) => world.call("PUT", `/v1/orgs/${a.id}/logo`, { token, body, headers: { "content-type": type } });
const logoOf = async (org) => (await world.db.inspect("SELECT logo_id, logo_type FROM organizations WHERE public_id = $1", [org.id]))[0];
const issued = async (org = a) => {
  const invoice = await world.addInvoice(org);
  return { ...invoice, ...await world.deliver(invoice.id) };
};
const pdf = (id, { org = a, token = viewer } = {}) => world.call("GET", `/v1/orgs/${org.id}/invoices/${id}/pdf`, { token });
const payerPdf = (token) => world.call("GET", `/v1/pay/${token}/pdf`);
const rows = (id) => world.db.inspect("SELECT p.* FROM invoice_pdfs p JOIN invoices i ON i.id = p.invoice_id WHERE i.public_id = $1 ORDER BY p.id", [id]);

// --- Logos ---

test("a PNG or JPEG is stored under IDs the server made, whatever the request calls it", async () => {
  for (const [body, type, claimed] of [[PNG, "image/png", "image/png"], [JPEG, "image/jpeg", "image/png"], [PNG, "image/png", "text/html"]]) {
    const before = world.stored.size;
    assert.equal((await upload(body, claimed)).status, 204);
    const { logo_id: id, logo_type: stored } = await logoOf(a);
    assert.equal(stored, type);
    assert.equal(world.stored.size, before + 1); // a new file, so an old one can't be changed
    assert.deepEqual(world.stored.get(`/duebird/logos/${a.id}/${id}`), { body, type });
  }
});

test("anything that isn't entirely a PNG or JPEG is refused, whatever it claims (SC-ATT-1.1)", async () => {
  await upload(PNG);
  const [before, files] = [await logoOf(a), world.stored.size];
  const end = chunk("IEND");
  const html = Buffer.from("<html><script>alert(1)</script></html>");
  const broken = Buffer.from(PNG);
  broken[broken.length - 20] ^= 1; // in the picture itself, so only its checksum shows it
  for (const [name, body] of Object.entries({
    "nothing": Buffer.alloc(0), "HTML": html, "an SVG": Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'),
    "a GIF": Buffer.from("GIF89a\x01\x00\x01\x00\x00\x00\x00;", "latin1"), "a PDF": Buffer.from("%PDF-1.7"),
    "only the first bytes of a PNG": PNG_START, "a PNG start with HTML after it": Buffer.concat([PNG_START, html]),
    "a JPEG start with HTML after it": Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), html]),
    "a PNG that is also a ZIP": Buffer.concat([PNG, Buffer.from("PK\x05\x06"), Buffer.alloc(18)]), "a PNG with HTML after it": Buffer.concat([PNG, html]),
    "a JPEG with HTML after it": Buffer.concat([JPEG, html]), "HTML before a PNG": Buffer.concat([html, PNG]),
    "a PNG cut short": PNG.subarray(0, -5), "a PNG with a changed byte": broken, "a PNG without a picture": png(header(), end), "a PNG without a header": png(pixels, end),
    "two headers": png(header(), header(), pixels, end), "an unknown part that matters": png(header(), chunk("EVIL"), pixels, end),
    "no width": png(header(0, 1), pixels, end), "too wide": png(header(4097, 1), pixels, end), "too many pixels": png(header(4096, 4096), pixels, end),
    "a JPEG cut short": JPEG.subarray(0, -2), "a JPEG without a picture": jpeg(segments.tables, segments.frame()), "a JPEG without a frame": jpeg(segments.scan),
    "a JPEG that is too wide": jpeg(segments.tables, segments.frame(5000, 1), segments.scan), "a lossless JPEG": jpeg(segments.tables, segments.frame(1, 1, 0xc3), segments.scan),
    "too large": png(header(), chunk("tEXt", Buffer.alloc(1024 * 1024)), pixels, end),
  })) {
    for (const claimed of ["image/png", "image/jpeg"]) assert.equal((await upload(body, claimed)).status, 400, name);
  }
  assert.deepEqual([await logoOf(a), world.stored.size], [before, files]);
});

test("only the picture is kept: comments, camera data and hidden files are left behind", async () => {
  const hidden = "<script>alert(1)</script>";
  const text = Buffer.from(`Comment\0${hidden}`);
  for (const [body, clean] of [
    [png(header(), chunk("tEXt", text), chunk("eXIf", text), pixels, chunk("tIME", Buffer.alloc(7)), chunk("IEND")), PNG],
    [jpeg(segments.jfif, segments.camera(hidden), segments.comment(hidden), segments.tables, segments.frame(), segments.scan), JPEG],
  ]) {
    assert.equal((await upload(body)).status, 204);
    const { logo_id: id } = await logoOf(a);
    const { body: stored } = world.stored.get(`/duebird/logos/${a.id}/${id}`);
    assert.ok(!stored.includes("script"));
    assert.deepEqual(stored, clean);
  }
});

test("if the file store is down, the old logo stays", async () => {
  const before = await logoOf(a);
  world.state.filesFail = true;
  try {
    assert.equal((await upload(PNG)).status, 503);
  } finally {
    world.state.filesFail = false;
  }
  assert.deepEqual(await logoOf(a), before);
});

test("members get a short link to their own logo, as a download", async () => {
  await upload(PNG);
  const { json } = await world.call("GET", `/v1/orgs/${a.id}`, { token: viewer });
  const link = new URL(json.logoUrl);
  assert.equal(`${link.origin}${link.pathname}`, `${FILES}/duebird/logos/${a.id}/${(await logoOf(a)).logo_id}`);
  assert.equal(link.searchParams.get("response-content-disposition"), 'attachment; filename="logo.png"');
  assert.equal(link.searchParams.get("X-Amz-Expires"), "300");
  assert.equal((await world.call("GET", `/v1/orgs/${b.id}`, { token: await world.signIn(b.owner) })).json.logoUrl, undefined);
});

// --- PDFs ---

test("the first request asks the worker, once, and later ones get a link that lasts 5 minutes", async () => {
  const invoice = await issued();
  world.jobs.length = 0;
  const answers = await Promise.all([pdf(invoice.id), pdf(invoice.id), payerPdf(invoice.payToken)]);
  for (const res of answers) assert.deepEqual([res.status, res.text, res.headers.get("retry-after")], [202, "", "2"]);
  const [row, ...others] = await rows(invoice.id);
  assert.equal(others.length, 0);
  assert.deepEqual(world.jobs, [{ name: "general.render_pdf", args: { pdf_id: row.public_id } }]);
  await world.finishPdf(invoice.id);
  for (const res of [await pdf(invoice.id), await payerPdf(invoice.payToken)]) {
    assert.deepEqual([res.status, res.headers.get("referrer-policy"), res.headers.get("cache-control")], [302, "no-referrer", "no-store"]);
    const link = new URL(res.headers.get("location"));
    assert.equal(`${link.origin}${link.pathname}`, `${FILES}/duebird/pdfs/${a.id}/${row.public_id}`);
    assert.equal(link.searchParams.get("response-content-disposition"), `attachment; filename="${invoice.number}.pdf"`);
    assert.equal(link.searchParams.get("response-content-type"), "application/pdf");
    assert.equal(link.searchParams.get("X-Amz-Expires"), "300");
  }
  assert.equal(world.jobs.length, 1);
});

test("a failed one can be asked for again, and a lost job leaves the request for the sweep", async () => {
  const invoice = await issued();
  await pdf(invoice.id);
  await world.finishPdf(invoice.id, "failed");
  world.state.jobsFail = true;
  try {
    assert.equal((await pdf(invoice.id)).status, 202);
  } finally {
    world.state.jobsFail = false;
  }
  assert.deepEqual((await rows(invoice.id)).map(({ status }) => status), ["failed", "queued"]);
});

test("a draft or void invoice has no PDF", async () => {
  const { id } = await world.addInvoice(a);
  for (const status of ["draft", "void"]) {
    if (status === "void") await world.issue(id, status);
    assert.deepEqual([(await pdf(id)).json.code, (await rows(id)).length], ["invoice_not_issued", 0]);
  }
});

test("a pay link gives its own invoice's PDF and no other, and stops with the invoice (SC-PAY-1.2)", async () => {
  const [mine, sibling, foreign] = [await issued(), await issued(), await issued(b)];
  for (const { payToken, id } of [mine, sibling, foreign]) {
    await payerPdf(payToken);
    await world.finishPdf(id);
  }
  const fileOf = async (invoice) => new URL((await payerPdf(invoice.payToken)).headers.get("location")).pathname.split("/").at(-1);
  for (const invoice of [mine, sibling, foreign]) assert.equal(await fileOf(invoice), (await rows(invoice.id))[0].public_id);
  // The token opens the payer's route only, and nothing in the request picks another invoice.
  assert.equal((await pdf(mine.id, { token: mine.payToken })).status, 401);
  assert.equal((await world.call("GET", `/v1/pay/${mine.payToken}/pdf?invoiceId=${sibling.id}`)).status, 400);
  for (const guess of [mine.id, mine.reportToken, `${mine.payToken}x`, (await rows(mine.id))[0].public_id]) assert.equal((await payerPdf(guess)).status, 404);
  for (const status of ["paid", "void"]) {
    await world.issue(mine.id, status);
    assert.equal((await payerPdf(mine.payToken)).status, 404, status);
  }
});

test("another organization's PDF can't be reached by its ID (SC-ATT-1.3)", async () => {
  const foreign = await issued(b);
  await pdf(foreign.id, { org: b, token: await world.signIn(b.owner) });
  await world.finishPdf(foreign.id);
  assert.equal((await pdf(foreign.id)).status, 404);
  assert.equal((await pdf(foreign.id, { org: b })).status, 404);
  assert.equal((await pdf((await rows(foreign.id))[0].public_id)).status, 404); // the file's own ID opens nothing
});

test("a storage key is a known kind and two IDs", () => {
  const id = "0f8fad5b-d9cb-469f-a165-70867728950e";
  assert.equal(keyOf({ kind: "pdfs", organization: id, id }), `pdfs/${id}/${id}`);
  for (const file of [{ kind: "exports", organization: id, id }, { kind: "pdfs", organization: "..", id }, { kind: "pdfs", organization: id, id: `${id}/../x` },
    { kind: "pdfs", organization: id, id: "logo.png" }, { kind: "constructor", organization: id, id }]) assert.throws(() => keyOf(file), TypeError);
});

test("links and requests are signed the way AWS documents it", () => {
  // The example in "Authenticating Requests: Using Query Parameters".
  assert.match(signedLink({ target: "https://examplebucket.s3.amazonaws.com/test.txt", seconds: 86400, accessKey: "AKIAIOSFODNN7EXAMPLE",
    secretKey: ["wJalrXUtnFEMI/K7MDENG", "bPxRfiCYEXAMPLEKEY"].join("/"), now: Date.UTC(2013, 4, 24) }), /Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404$/);
  // The same input as in the worker's test_rendering.py, and the same signature.
  assert.equal(signedHeaders({ method: "PUT", target: "http://files:9000/duebird/pdfs/a/b", body: "%PDF-", headers: { "content-type": "application/pdf" },
    accessKey: "key", secretKey: "secret", now: Date.UTC(2026, 11, 27, 1, 2, 3) }).authorization, "AWS4-HMAC-SHA256 Credential=key/20261227/us-east-1/s3/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=14425aec31b2143950424dc2738d854570e633e975348652abc6f9509649d52c");
});

test("the API's role can ask for a PDF, but not say that one is ready", async () => {
  const { id } = await issued();
  await pdf(id);
  const client = await world.db.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.current_org', '1', true)", []);
    await assert.rejects(client.query("UPDATE invoice_pdfs SET status = 'ready'", []), /permission denied/);
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
});

test("no link or signature is logged", () => {
  assert.doesNotMatch(JSON.stringify(world.logs), /X-Amz|files\.duebird/);
});
