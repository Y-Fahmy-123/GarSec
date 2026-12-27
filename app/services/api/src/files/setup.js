// Prepares the file store: the bucket, encryption, clean-up, and an account each for the API
// and the worker, limited to what they do (ADR-011). Safe to run again. It's the
// only thing that gets the store's administrator password, in its own process:
// `node src/files/setup.js`.
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { loadFilesSetupConfig } from "../config.js";
import { createSafeClient } from "../http/safe-client.js";
import { describeError, log } from "../log.js";
import { signedHeaders } from "./signature.js";

// Neither can list files, or replace the other's. Only receipts can be deleted: people
// ask for that, and no clean-up rule can tell which one they mean.
const ACCOUNTS = [
  { name: "duebird-api", read: ["logos/*", "pdfs/*", "receipts/*", "reports/*", "exports/*"], write: ["logos/*", "receipts/*"], remove: ["receipts/*"] },
  { name: "duebird-worker", read: ["logos/*"], write: ["pdfs/*", "reports/*", "exports/*"] },
];
const ENCRYPTION = '<ServerSideEncryptionConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Rule><ApplyServerSideEncryptionByDefault>'
  + "<SSEAlgorithm>AES256</SSEAlgorithm></ApplyServerSideEncryptionByDefault></Rule></ServerSideEncryptionConfiguration>";
// The API stops linking to a file a little earlier than this: see src/db/repositories.js.
const DAYS_KEPT = { exports: 7, reports: 90 };
const CLEAN_UP = `<LifecycleConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${Object.entries(DAYS_KEPT).map(([kind, days]) =>
  `<Rule><ID>${kind}</ID><Filter><Prefix>${kind}/</Prefix></Filter><Status>Enabled</Status><Expiration><Days>${days}</Days></Expiration></Rule>`).join("")}</LifecycleConfiguration>`;

export async function setUpFiles({ url, bucket, adminUser, adminPassword, passwords }, http) {
  async function call(path, { body = "", headers = {}, allow = [200] } = {}) {
    const target = `${url}${path}`;
    const { status } = await http.request(target, {
      method: "PUT", body, headers: signedHeaders({ method: "PUT", target, body, headers, accessKey: adminUser, secretKey: adminPassword }) });
    if (!allow.includes(status)) throw new Error(`the file store answered ${status}`);
  }
  await call(`/${bucket}`, { allow: [200, 409] }); // 409: it's already there
  for (const [setting, body] of [["encryption", ENCRYPTION], ["lifecycle", CLEAN_UP]]) {
    await call(`/${bucket}?${setting}=`, { body, headers: { "content-md5": createHash("md5").update(body).digest("base64") } });
  }
  for (const { name, read, write, remove } of ACCOUNTS) {
    const allow = (Action, paths) => ({ Effect: "Allow", Action: [Action], Resource: paths.map((path) => `arn:aws:s3:::${bucket}/${path}`) });
    await call(`/rustfs/admin/v3/add-canned-policy?name=${name}`, {
      body: JSON.stringify({ Version: "2012-10-17", Statement: [
        allow("s3:GetObject", read), allow("s3:PutObject", write), ...(remove ? [allow("s3:DeleteObject", remove)] : [])] }) });
    await call(`/rustfs/admin/v3/add-user?accessKey=${name}`, { body: JSON.stringify({ secretKey: passwords[name], status: "enabled" }) });
    await call(`/rustfs/admin/v3/set-user-or-group-policy?policyName=${name}&userOrGroup=${name}&isGroup=false`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = loadFilesSetupConfig();
  const http = createSafeClient({ allowedOrigins: [config.url], internal: true });
  try {
    await setUpFiles(config, http);
    log("files.ready");
  } catch (error) {
    log("files.setup_failed", describeError(error));
    process.exitCode = 1;
  } finally {
    await http.close();
  }
}
