"""TC-PDF-1.3 and DT-11: spike 3 again, against the real container
(T-WRK-12, T-WRK-13, T-WRK-25). It's run as it's deployed: see compose.yaml."""
import http.client
import io
import json
import os
import sys
import threading
import time
import urllib.request
from pathlib import Path

import pytest
from pypdf import PdfReader

sys.path.insert(0, str(Path(__file__).parent.parent / "seccomp"))
import make  # noqa: E402

PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="


def post(body, path="/render", method="POST", headers=None):
    connection = http.client.HTTPConnection("renderer", 9000, timeout=40)
    connection.request(method, path, body if isinstance(body, bytes) else body.encode(), headers or {})
    response = connection.getresponse()
    return response.status, response.read()


def text_of(pdf):
    return "\n".join(page.extract_text() for page in PdfReader(io.BytesIO(pdf)).pages)


def hits():
    return urllib.request.urlopen("http://canary/hits", timeout=5).read().decode().split()


def test_an_invoice_with_an_embedded_image_becomes_a_pdf():
    status, pdf = post(f"<h1>Invoice INV-1</h1><img src='data:image/png;base64,{PIXEL}'>")
    assert status == 200 and pdf.startswith(b"%PDF-")
    assert "Invoice INV-1" in text_of(pdf)
    assert len(PdfReader(io.BytesIO(pdf)).pages[0].images) == 1


HOSTILE = """<meta charset="utf-8"><link rel="stylesheet" href="http://canary/css"><link rel="preload" as="image" href="http://canary/preload">
<link rel="dns-prefetch" href="http://canary"><link rel="preconnect" href="http://canary"><link rel="prefetch" href="http://canary/prefetch">
<style>@import url(http://canary/import); @font-face {font-family: x; src: url(http://canary/font)} body {background: url(http://canary/background); font-family: x}</style>
<h1>hostile</h1><img src="http://canary/img"><img src="http://canary/redirect"><img srcset="http://canary/srcset 1x"><iframe src="http://canary/iframe" width="600" height="60"></iframe>
<iframe src="file:///etc/passwd" width="600" height="200"></iframe><iframe srcdoc="<img src=http://canary/srcdoc>"></iframe>
<object data="http://canary/object"></object><embed src="http://canary/embed"><video src="http://canary/video" poster="http://canary/poster"></video>
<svg><image href="http://canary/svg"/><use href="http://canary/use#x"/></svg><img src="http://169.254.169.254/latest/meta-data/">
<script>fetch("http://canary/fetch"); document.body.append("SCRIPT RAN")</script><img src=x onerror="document.body.append('SCRIPT RAN')">
<noscript>scripts are off</noscript><meta http-equiv="refresh" content="0;url=http://canary/refresh">"""


def test_hostile_html_reaches_nothing_and_runs_nothing():
    assert urllib.request.urlopen("http://canary/control", timeout=5).read() == b"CANARY-SECRET"  # it can be reached from this network
    before = hits()
    assert "/control" in before
    status, pdf = post(HOSTILE)
    time.sleep(1)
    assert hits() == before
    assert status == 200
    text = text_of(pdf)
    assert "hostile" in text and "scripts are off" in text
    for leak in ("CANARY-SECRET", "SCRIPT RAN", "root:"):
        assert leak not in text


def renderer_processes():
    """The renderer container's processes: this container shares its list."""
    for entry in Path("/proc").iterdir():
        if entry.name.isdigit() and int(entry.name) != os.getpid():
            try:
                yield entry, (entry / "cmdline").read_bytes().replace(b"\0", b" ").decode()
            except OSError:
                pass


def server_process():
    [found] = [entry for entry, command in renderer_processes() if command.strip() == "python server.py"]
    return found


def test_the_container_has_no_way_out_no_rights_and_no_secrets():
    server = server_process()
    routes = [line.split() for line in (server / "net/route").read_text().splitlines()[1:]]
    assert routes and all(destination != "00000000" for _, destination, *_ in routes)  # its own network, and no default route
    status = dict(line.split(":\t") for line in (server / "status").read_text().splitlines() if ":\t" in line)
    assert status["Uid"].split()[0] == "1000" and status["NoNewPrivs"] == "1" and status["Seccomp"] == "2"
    assert all(int(status[name], 16) == 0 for name in ("CapEff", "CapPrm", "CapBnd", "CapInh"))
    root = next(line.split() for line in (server / "mounts").read_text().splitlines() if line.split()[1] == "/")
    assert "ro" in root[3].split(",")
    names = {entry.split("=")[0] for entry in (server / "environ").read_text().split("\0") if entry}
    # GPG_KEY is the public name of the key that signs Python's releases.
    assert names <= {"PATH", "HOSTNAME", "HOME", "LANG", "GPG_KEY", "PYTHON_VERSION", "PYTHON_SHA256", "PYTHONDONTWRITEBYTECODE", "PYTHONUNBUFFERED", "PLAYWRIGHT_BROWSERS_PATH"}


def test_page_processes_run_in_the_sandbox():
    """Looks at the namespaces, not at the setting (spike 3)."""
    server = server_process()
    ours = {kind: os.readlink(server / "ns" / kind) for kind in ("user", "net", "pid")}
    stop = threading.Event()

    def keep_busy():
        while not stop.is_set():
            post("<p>x</p>" * 5000)

    worker = threading.Thread(target=keep_busy)
    worker.start()
    seen = []
    try:
        deadline = time.monotonic() + 20
        while len(seen) < 3 and time.monotonic() < deadline:
            for entry, command in renderer_processes():
                assert "--no-sandbox" not in command
                if "--type=renderer" in command:
                    try:
                        seen.append({kind: os.readlink(entry / "ns" / kind) for kind in ours})
                    except OSError:
                        pass  # it ended meanwhile
    finally:
        stop.set()
        worker.join()
    assert seen, "no page process was seen, so this proves nothing"
    for namespaces in seen:
        assert all(namespaces[kind] != ours[kind] for kind in ours)


def test_a_document_that_never_finishes_is_stopped_and_the_next_one_renders():
    # There are no scripts to loop, but a picture can be endless work too.
    started = time.monotonic()
    noise = "<filter id=f><feTurbulence baseFrequency=.01 numOctaves=100000 /><feColorMatrix values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1'/></filter>"
    status, body = post(f"<svg width=2000 height=2000>{noise}{'<rect width=2000 height=2000 filter=url(#f) />' * 200}</svg>")
    assert (status, json.loads(body)) == (422, {"code": "too_slow"}) and time.monotonic() - started < 25
    assert post("<p>next</p>")[0] == 200


def test_requests_that_make_no_sense_are_refused():
    assert post(b"\xff\xfe")[0] == 400
    assert post("x", headers={"Content-Length": str(8 * 1024 * 1024 + 1)})[0] == 413
    assert post("x", path="/")[0] == 404
    assert post("x", headers={"Content-Length": "-1"})[0] == 400
    assert post("", method="GET", path="/healthz") == (200, b'{"status":"ok"}')


def test_the_profile_is_dockers_plus_three_calls():
    profile = json.loads((Path(make.HERE) / "renderer.json").read_text())
    default = json.loads((Path(make.HERE) / "docker-default.json").read_text())
    assert profile == make.make(default)
    allowed = {name for rule in profile["syscalls"] if rule["action"] == "SCMP_ACT_ALLOW" for name in rule["names"]}
    plain = {name for rule in default["syscalls"] if rule["action"] == "SCMP_ACT_ALLOW" and not rule.get("includes", {}).get("caps") for name in rule["names"]}
    assert allowed - plain == {"unshare", "chroot"}  # clone was allowed before, but not for new namespaces
    assert not allowed & {"mount", "bpf", "setns", "init_module", "finit_module", "reboot", "perf_event_open", "pivot_root"}
    # A Kubernetes node ignores conditions, so there may be none.
    assert all(set(rule) <= {"names", "action", "args", "errnoRet"} for rule in profile["syscalls"])
