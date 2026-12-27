"""The file store, as far as the worker may use it (ADR-011): it reads logos and adds
PDFs, reports and exports. Requests are signed here, with AWS Signature Version 4, because the AWS library
would make its own HTTP calls, around the safe client. The API has the same in
src/files/signature.js."""
import hashlib
import hmac
from datetime import datetime, timezone
from urllib.parse import urlsplit
from uuid import UUID

from .http.safe_client import OutboundError, SafeClient

REGION = "us-east-1"
MAX_LOGO_BYTES = 1024 * 1024


def _hmac(key, text):
    return hmac.new(key, text.encode(), hashlib.sha256).digest()


def signed_headers(method, target, body, headers, access_key, secret_key, now=None):
    url = urlsplit(target)
    stamp = (now or datetime.now(timezone.utc)).strftime("%Y%m%dT%H%M%SZ")
    payload = hashlib.sha256(body).hexdigest()
    every = dict(sorted({**headers, "host": url.netloc, "x-amz-content-sha256": payload, "x-amz-date": stamp}.items()))
    names = ";".join(every)
    canonical = "\n".join([method, url.path, "", *(f"{name}:{value}" for name, value in every.items()), "", names, payload])
    scope = f"{stamp[:8]}/{REGION}/s3/aws4_request"
    key = f"AWS4{secret_key}".encode()
    for part in (stamp[:8], REGION, "s3", "aws4_request"):
        key = _hmac(key, part)
    signature = _hmac(key, "\n".join(["AWS4-HMAC-SHA256", stamp, scope, hashlib.sha256(canonical.encode()).hexdigest()])).hex()
    return {**every, "authorization": f"AWS4-HMAC-SHA256 Credential={access_key}/{scope}, SignedHeaders={names}, Signature={signature}"}


class FileStore:
    def __init__(self, url, bucket, access_key, secret_key):
        self._url, self._bucket, self._access_key, self._secret_key = url, bucket, access_key, secret_key
        self._client = SafeClient([url], internal=True, total_seconds=60, max_bytes=MAX_LOGO_BYTES)

    def _request(self, method, kind, organization, name, body=b"", headers=None):
        # UUID() refuses anything that isn't an ID, so a key is only ever three known parts.
        target = f"{self._url}/{self._bucket}/{kind}/{UUID(str(organization))}/{UUID(str(name))}"
        status, answer = self._client.request(
            method, target, signed_headers(method, target, body, headers or {}, self._access_key, self._secret_key), body)
        if status != 200:
            raise OutboundError(f"files_answered_{status}")
        return answer

    def logo(self, organization, logo_id):
        return self._request("GET", "logos", organization, logo_id)

    def add_pdf(self, organization, pdf_id, content):
        self._request("PUT", "pdfs", organization, pdf_id, content, {"content-type": "application/pdf"})

    def add_report(self, organization, run_id, content):
        self._request("PUT", "reports", organization, run_id, content, {"content-type": "text/csv; charset=utf-8"})

    def add_export(self, organization, export_id, content):
        self._request("PUT", "exports", organization, export_id, content, {"content-type": "text/csv; charset=utf-8"})
