"""TC-X.11 (T-WRK-17, T-WRK-30). Same rules as the API's client."""
import time

import pytest

from src.http.safe_client import OutboundError, SafeClient, is_public_address, public_client
from .conftest import answer_json


def refusal(client, target):
    with pytest.raises(OutboundError) as caught:
        client.get_json(target)
    return caught.value.code


@pytest.mark.parametrize("address", [
    "127.0.0.1", "10.0.0.1", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "198.18.0.1",
    "::1", "::", "fe80::1", "fd00::1", "::ffff:10.0.0.1", "::ffff:169.254.169.254", "64:ff9b::a00:1", "2002:a00:1::", "2001:db8::1", "ff02::1", "x"])
def test_addresses_that_are_not_public(address):
    assert not is_public_address(address)


def test_public_addresses():
    assert all(is_public_address(address) for address in ("1.1.1.1", "93.184.215.14", "2606:4700:4700::1111"))


def test_a_name_that_leads_inside_is_never_connected_to(web):
    port = web.server_port
    for answer in (["127.0.0.1"], ["1.1.1.1", "127.0.0.1"], ["::ffff:127.0.0.1"], []):
        lookups = []

        def lookup(host, _port):
            lookups.append(host)
            return answer

        assert refusal(SafeClient(["https://vendor.test"], lookup=lookup), "https://vendor.test/x") == "address_refused"
        assert lookups == ["vendor.test"]  # one lookup, so there's no second answer to swap
    assert refusal(SafeClient([f"https://127.0.0.1:{port}"]), f"https://127.0.0.1:{port}/") == "https_required"
    assert refusal(SafeClient(["https://127.0.0.1"]), "https://127.0.0.1/") == "address_refused"
    assert web.requests == []


def test_only_listed_origins_over_https(web):
    client = SafeClient(["https://vendor.test", "http://vendor.test"], lookup=lambda *_: pytest.fail("looked up"))
    assert refusal(client, "http://vendor.test/") == "https_required"
    for target in ("https://other.test/", "https://vendor.test:8443/", "https://vendor.test.evil.test/", "file:///etc/passwd", "//vendor.test/"):
        assert refusal(client, target) == "host_not_allowed", target
    assert refusal(client, "https://vendor.test@evil.test/") == "credentials_in_url"


def test_a_redirect_is_refused_not_followed(web):
    web.answer = lambda handler: answer_json(handler, {}, 302, [("Location", f"{web.origin}/secret")])
    assert refusal(SafeClient([web.origin], internal=True), f"{web.origin}/start") == "redirect_refused"
    assert [path for path, _ in web.requests] == ["/start"]


def test_a_slow_drip_and_a_flood_are_cut_off(web):
    def drip(handler):
        handler.send_response(200)
        handler.end_headers()
        try:
            for _ in range(50):
                handler.wfile.write(b" ")
                time.sleep(0.1)
        except OSError:
            pass

    web.answer = drip
    started = time.monotonic()
    assert refusal(SafeClient([web.origin], internal=True, total_seconds=0.5), web.origin) == "timeout"
    assert time.monotonic() - started < 1.5
    web.answer = lambda handler: answer_json(handler, "x" * (1024 * 1024 + 1))
    assert refusal(SafeClient([web.origin], internal=True), web.origin) == "response_too_large"


def test_an_ordinary_answer(web):
    web.answer = lambda handler: answer_json(handler, {"ok": True})
    assert SafeClient([web.origin], internal=True).get_json(f"{web.origin}/x") == {"ok": True}
    web.answer = lambda handler: answer_json(handler, {}, 500)
    assert refusal(SafeClient([web.origin], internal=True), web.origin) == "answered_500"


def test_the_status_comes_without_the_rest_of_the_answer(web):
    """For webhooks: an endless or huge answer costs nothing, because nobody reads it."""
    def endless(handler):
        handler.send_response(200)
        handler.end_headers()
        try:
            for _ in range(100):
                handler.wfile.write(b"x" * 65536)
                time.sleep(0.05)
        except OSError:
            pass

    web.answer = endless
    started = time.monotonic()
    assert SafeClient([web.origin], internal=True).status_of("GET", web.origin) == 200
    assert time.monotonic() - started < 1
    web.answer = lambda handler: answer_json(handler, {}, 302, [("Location", f"{web.origin}/secret")])
    with pytest.raises(OutboundError, match="redirect_refused"):
        SafeClient([web.origin], internal=True).status_of("GET", f"{web.origin}/start")


@pytest.mark.parametrize("target, code", [
    ("http://hooks.test/", "https_required"), ("https://hooks.test:8443/", "https_required"), ("https://user:pw@hooks.test/", "credentials_in_url"), ("ftp://hooks.test/", "https_required"),
    ("https://hooks.test:x/", "invalid_url"), ("https://[::1/", "invalid_url"), ("https://127.0.0.1/", "address_refused"), ("https://[::ffff:10.0.0.1]/", "address_refused"), ("https://2130706433/", "address_refused"),
    ("https://" + "x" * 70 + ".test/", "request_failed")])
def test_the_client_for_customers_addresses_has_the_full_rules(target, code):
    with pytest.raises(OutboundError) as caught:
        public_client(target).status_of("POST", target, {}, b"")
    assert caught.value.code == code
