// AWS Signature Version 4 for S3, which the file store speaks (ADR-011). The AWS
// library would make its own HTTP calls, around the safe client.
// https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-authenticating-requests.html
import { createHash, createHmac } from "node:crypto";

const REGION = "us-east-1";
const hmac = (key, text) => createHmac("sha256", key).update(text).digest();
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const encode = (text) => encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const sorted = (entries) => entries.sort(([a], [b]) => (a < b ? -1 : 1));

function sign({ method, url, query, headers, payloadHash, secretKey, stamp }) {
  const names = sorted(Object.entries(headers));
  const signedHeaders = names.map(([name]) => name).join(";");
  const canonical = [method, url.pathname, query, ...names.map(([name, value]) => `${name}:${value}`), "", signedHeaders, payloadHash].join("\n");
  const scope = `${stamp.slice(0, 8)}/${REGION}/s3/aws4_request`;
  const key = [REGION, "s3", "aws4_request"].reduce(hmac, hmac(`AWS4${secretKey}`, stamp.slice(0, 8)));
  return hmac(key, ["AWS4-HMAC-SHA256", stamp, scope, sha256(canonical)].join("\n")).toString("hex");
}
const queryOf = (parameters) => sorted(Object.entries(parameters).map(([name, value]) => [encode(name), encode(value)])).map((pair) => pair.join("=")).join("&");
const stampOf = (now) => new Date(now).toISOString().replace(/[-:]|\.\d{3}/g, "");
const credential = (accessKey, stamp) => `${accessKey}/${stamp.slice(0, 8)}/${REGION}/s3/aws4_request`;

// The headers that make a request from this service count.
export function signedHeaders({ method, target, body = "", headers = {}, accessKey, secretKey, now = Date.now() }) {
  const url = new URL(target);
  const stamp = stampOf(now);
  const payloadHash = sha256(body);
  const all = { ...headers, host: url.host, "x-amz-content-sha256": payloadHash, "x-amz-date": stamp };
  const signature = sign({
    method, url, query: queryOf(Object.fromEntries(url.searchParams)), headers: all, payloadHash, secretKey, stamp });
  return {
    ...all,
    authorization: `AWS4-HMAC-SHA256 Credential=${credential(accessKey, stamp)}, SignedHeaders=${Object.keys(all).sort().join(";")}, Signature=${signature}`,
  };
}

// A link that lets anyone who has it GET one file until it expires. `parameters`
// are part of the signature, so they can't be changed.
export function signedLink({ target, parameters = {}, seconds, accessKey, secretKey, now = Date.now() }) {
  const url = new URL(target);
  const stamp = stampOf(now);
  const query = queryOf({
    ...parameters, "X-Amz-Algorithm": "AWS4-HMAC-SHA256", "X-Amz-Credential": credential(accessKey, stamp), "X-Amz-Date": stamp,
    "X-Amz-Expires": String(seconds), "X-Amz-SignedHeaders": "host" });
  const signature = sign({ method: "GET", url, query, headers: { host: url.host }, payloadHash: "UNSIGNED-PAYLOAD", secretKey, stamp });
  return `${url.origin}${url.pathname}?${query}&X-Amz-Signature=${signature}`;
}
