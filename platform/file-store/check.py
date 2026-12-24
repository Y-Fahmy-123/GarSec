"""Checks that the file store does what ADR-007 and ADR-011 need.

Every "must be refused" check has a partner that must be allowed. Without it,
a store that is simply broken would pass.
"""
import datetime
import hashlib
import json
import os
import pathlib
import secrets
import sys
import time

import boto3
import requests
from botocore.auth import SigV4Auth
from botocore.awsrequest import AWSRequest
from botocore.config import Config
from botocore.credentials import Credentials
from botocore.exceptions import ClientError

URL = os.environ["FILES_URL"]
ADMIN = (os.environ["FILES_ADMIN_USER"], os.environ["FILES_ADMIN_PASSWORD"])
BUCKET = "check-" + secrets.token_hex(4)
ORG = "0b7e6c1e-org-a"
failed = 0


def client(key, secret):
    return boto3.client(
        "s3", endpoint_url=URL, aws_access_key_id=key, aws_secret_access_key=secret, region_name="us-east-1",
        config=Config(signature_version="s3v4", s3={"addressing_style": "path"}, retries={"max_attempts": 1}))


def admin_call(path, params, body=b""):
    req = AWSRequest("PUT", f"{URL}/rustfs/admin/v3/{path}", data=body, params=params,
                     headers={"x-amz-content-sha256": hashlib.sha256(body).hexdigest()})
    SigV4Auth(Credentials(*ADMIN), "s3", "us-east-1").add_auth(req)
    p = req.prepare()
    r = requests.put(p.url, data=body, headers=dict(p.headers), timeout=10)
    r.raise_for_status()


def account(name, read, write):
    """An account limited to the paths it needs."""
    arn = f"arn:aws:s3:::{BUCKET}/"
    policy = {"Version": "2012-10-17", "Statement": [
        {"Effect": "Allow", "Action": ["s3:GetObject"], "Resource": [arn + p for p in read]},
        {"Effect": "Allow", "Action": ["s3:PutObject"], "Resource": [arn + p for p in write]}]}
    name, password = f"{name}-{BUCKET}", secrets.token_urlsafe(24)
    admin_call("add-canned-policy", {"name": name}, json.dumps(policy).encode())
    admin_call("add-user", {"accessKey": name}, json.dumps({"secretKey": password, "status": "enabled"}).encode())
    admin_call("set-user-or-group-policy", {"policyName": name, "userOrGroup": name, "isGroup": "false"})
    return client(name, password)


def check(what, ok):
    global failed
    failed += not ok
    print(("PASS  " if ok else "FAIL  ") + what)


def allowed(fn):
    try:
        fn()
        return True
    except ClientError as e:
        if e.response["Error"]["Code"] != "AccessDenied":
            raise  # an unexpected error is not a refusal
        return False


for _ in range(30):
    try:
        client(*ADMIN).list_buckets()
        break
    except Exception:
        time.sleep(1)
admin = client(*ADMIN)
admin.create_bucket(Bucket=BUCKET)
READ = ["receipts/*", "logos/*", "pdfs/*", "reports/*", "exports/*"]
api = account("api", READ, ["receipts/*", "logos/*"])
worker = account("worker", READ, ["pdfs/*", "reports/*", "exports/*"])


def put(c, key, body=b"x"):
    return lambda: c.put_object(Bucket=BUCKET, Key=key, Body=body)


print("\nAccounts")
receipt = f"receipts/{ORG}/1"
check("API stores a receipt", allowed(put(api, receipt, b"receipt")))
check("worker stores a PDF", allowed(put(worker, f"pdfs/{ORG}/1")))
check("worker reads the receipt", allowed(lambda: worker.get_object(Bucket=BUCKET, Key=receipt)))
check("worker can't replace the receipt", not allowed(put(worker, receipt, b"changed")))
check("API can't replace the PDF", not allowed(put(api, f"pdfs/{ORG}/1")))
check("worker can't delete the receipt", not allowed(lambda: worker.delete_object(Bucket=BUCKET, Key=receipt)))
check("worker can't create a bucket", not allowed(lambda: worker.create_bucket(Bucket=BUCKET + "x")))
check("the receipt is unchanged", api.get_object(Bucket=BUCKET, Key=receipt)["Body"].read() == b"receipt")

print("\nDownload links")
put(admin, f"receipts/{ORG}/2")()


def link(seconds=300):
    return api.generate_presigned_url("get_object", ExpiresIn=seconds, Params={
        "Bucket": BUCKET, "Key": receipt, "ResponseContentDisposition": 'attachment; filename="receipt.pdf"'})


url = link()
r = requests.get(url, timeout=10)
check("a signed link works and downloads as an attachment",
      r.status_code == 200 and r.headers.get("content-disposition", "").startswith("attachment"))
for what, code in {
    "for another file": requests.get(url.replace(receipt, f"receipts/{ORG}/2"), timeout=10).status_code,
    "with 'attachment' changed to 'inline'": requests.get(url.replace("attachment", "inline"), timeout=10).status_code,
    "to upload instead": requests.put(url, data=b"x", timeout=10).status_code,
    "without its signature": requests.get(url.split("?")[0], timeout=10).status_code,
}.items():
    check(f"the link is refused {what} ({code})", code == 403)
short = link(2)
ok_first = requests.get(short, timeout=10).status_code == 200
time.sleep(4)
check("a link works, then stops after it expires", ok_first and requests.get(short, timeout=10).status_code == 403)

print("\nEncryption on disk")
disk = pathlib.Path("/disk")
marks = {n: secrets.token_bytes(48) for n in ("plain", "encrypted")}


def on_disk(mark):
    return any(mark in f.read_bytes() for f in disk.rglob("*") if f.is_file())


put(admin, "marks/plain", marks["plain"])()
admin.put_bucket_encryption(Bucket=BUCKET, ServerSideEncryptionConfiguration={
    "Rules": [{"ApplyServerSideEncryptionByDefault": {"SSEAlgorithm": "AES256"}}]})
put(admin, "marks/encrypted", marks["encrypted"])()
check("control: a file stored before encryption is readable on disk", on_disk(marks["plain"]))
check("a file stored after it isn't", not on_disk(marks["encrypted"]))
check("and still opens normally",
      admin.get_object(Bucket=BUCKET, Key="marks/encrypted")["Body"].read() == marks["encrypted"])

print("\nClean-up")
keys = {"kind first": f"exports/{ORG}/1", "organization first": f"tenants/{ORG}/exports/1", "receipt": receipt}
for k in ("kind first", "organization first"):
    put(admin, keys[k])()
# A date in the past makes the rule apply now. Production uses "7 days".
past = datetime.datetime(2026, 1, 1)
admin.put_bucket_lifecycle_configuration(Bucket=BUCKET, LifecycleConfiguration={"Rules": [
    {"ID": "exports", "Status": "Enabled", "Filter": {"Prefix": "exports/"}, "Expiration": {"Date": past}},
    {"ID": "wildcard", "Status": "Enabled", "Filter": {"Prefix": "tenants/*/exports/"}, "Expiration": {"Date": past}}]})


def exists():
    found = {o["Key"] for o in admin.list_objects_v2(Bucket=BUCKET).get("Contents", [])}
    return {n: k in found for n, k in keys.items()}


end = time.time() + int(os.environ.get("CLEANUP_WAIT", "300"))
while time.time() < end and exists()["kind first"]:
    time.sleep(5)
time.sleep(60)  # give the wildcard rule the same chance
left = exists()
check("exports/{org}/... is deleted", not left["kind first"])
check("receipts are kept", left["receipt"])
print(f"INFO  tenants/{{org}}/exports/... with a wildcard rule is {'KEPT' if left['organization first'] else 'deleted'}")

print(f"\n{failed} failed")
sys.exit(bool(failed))
