"""The only way the worker makes outbound HTTP calls (ADR-009, SC-X.11). The same
rules as the API's src/http/safe-client.js:

- Only the origins named when the client is created.
- HTTPS on port 443, to globally routable addresses. The address is checked when
  connecting, and that same address is used, so a DNS answer that changes later
  doesn't help.
- Redirects are never followed; a redirect is an error.
- Connect time, total time and response size are bounded.

internal=True is for Duebird's own services and the mock vendors, which have private
addresses and no TLS (RA-001). It lifts the address and HTTPS rules for the listed origins and nothing else.
"""
import ipaddress
import json
import socket
import ssl
import time
from urllib.parse import urlsplit

import httpcore

CONNECT_SECONDS = 3
TOTAL_SECONDS = 10
MAX_RESPONSE_BYTES = 1024 * 1024

# Everything that isn't globally routable unicast, as in src/http/addresses.js.
BLOCKED_V4 = [ipaddress.ip_network(net) for net in (
    "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24",
    "192.88.99.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/4", "240.0.0.0/4")]
GLOBAL_V6 = ipaddress.ip_network("2000::/3")
BLOCKED_V6 = [ipaddress.ip_network(net) for net in ("2001::/23", "2001:db8::/32", "2002::/16", "3fff::/20")]


class OutboundError(Exception):
    def __init__(self, code):
        super().__init__(f"outbound request failed: {code}")
        self.code = code


def is_public_address(text):
    try:
        address = ipaddress.ip_address(text)
    except ValueError:
        return False
    if address.version == 4:
        return not any(address in net for net in BLOCKED_V4)
    return address in GLOBAL_V6 and not any(address in net for net in BLOCKED_V6)


def resolve(host, port):
    return [info[4][0] for info in socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)]


class _Stream(httpcore.NetworkStream):
    """Holds every read and write to one deadline, so a slow drip can't stretch it."""

    def __init__(self, stream, deadline):
        self._stream = stream
        self._deadline = deadline

    def _left(self):
        left = self._deadline - time.monotonic()
        if left <= 0:
            raise OutboundError("timeout")
        return left

    def read(self, max_bytes, timeout=None):
        return self._stream.read(max_bytes, self._left())

    def write(self, buffer, timeout=None):
        self._stream.write(buffer, self._left())

    def start_tls(self, ssl_context, server_hostname=None, timeout=None):
        return _Stream(self._stream.start_tls(ssl_context, server_hostname, self._left()), self._deadline)

    def close(self):
        self._stream.close()

    def get_extra_info(self, info):
        return self._stream.get_extra_info(info)


class _Backend(httpcore.NetworkBackend):
    def __init__(self, internal, lookup, deadline):
        self._internal, self._lookup, self._deadline = internal, lookup, deadline

    def connect_tcp(self, host, port, timeout=None, local_address=None, socket_options=None):
        addresses = self._lookup(host, port)
        if not addresses or not (self._internal or all(is_public_address(address) for address in addresses)):
            raise OutboundError("address_refused")
        # The address itself, not the name: nothing is looked up a second time.
        stream = httpcore.SyncBackend().connect_tcp(addresses[0], port, min(CONNECT_SECONDS, self._deadline - time.monotonic()))
        return _Stream(stream, self._deadline)


class SafeClient:
    def __init__(self, origins, internal=False, lookup=resolve, total_seconds=TOTAL_SECONDS, max_bytes=MAX_RESPONSE_BYTES):
        self._origins, self._internal, self._lookup = set(origins), internal, lookup
        self._total_seconds, self._max_bytes = total_seconds, max_bytes

    def _check(self, target):
        url = urlsplit(target)
        if url.username is not None or url.password is not None:
            raise OutboundError("credentials_in_url")
        if f"{url.scheme}://{url.netloc}" not in self._origins:
            raise OutboundError("host_not_allowed")
        if not self._internal and (url.scheme != "https" or url.port not in (None, 443)):
            raise OutboundError("https_required")

    def request(self, method, target, headers=None, body=None):
        """The status and the bytes of the answer."""
        return self._send(method, target, headers, body, read=True)

    def status_of(self, method, target, headers=None, body=None):
        """The status alone. What else the answer holds is never read."""
        return self._send(method, target, headers, body, read=False)[0]

    def _send(self, method, target, headers, body, read):
        self._check(target)
        deadline = time.monotonic() + self._total_seconds
        answer = b""
        try:
            with httpcore.ConnectionPool(
                ssl_context=ssl.create_default_context(), network_backend=_Backend(self._internal, self._lookup, deadline),
            ) as pool, pool.stream(method, target, headers=headers or {}, content=body) as response:
                status = response.status
                for chunk in response.iter_stream() if read else ():
                    answer += chunk
                    if len(answer) > self._max_bytes:
                        raise OutboundError("response_too_large")
        except (httpcore.TimeoutException, TimeoutError):
            raise OutboundError("timeout") from None
        except (httpcore.NetworkError, httpcore.ProtocolError, OSError, UnicodeError):  # the last for a name that DNS can't hold
            raise OutboundError("request_failed") from None
        if 300 <= status < 400:
            raise OutboundError("redirect_refused")
        return status, answer

    def request_json(self, method, target, headers=None, body=None):
        status, answer = self.request(method, target, headers, body)
        if status != 200:
            raise OutboundError(f"answered_{status}")
        try:
            return json.loads(answer)
        except (ValueError, RecursionError):
            raise OutboundError("unreadable") from None

    def get_json(self, target, headers=None):
        return self.request_json("GET", target, headers)


def public_client(target, lookup=resolve, total_seconds=TOTAL_SECONDS):
    """For an address that a customer chose: that one origin, under the full public rules.
    There is no way to ask for an exception here. Make a new one for each request."""
    try:
        url = urlsplit(target)
        _ = url.port  # raises if it isn't a number
        return SafeClient([f"{url.scheme}://{url.netloc}"], lookup=lookup, total_seconds=total_seconds)
    except ValueError:
        raise OutboundError("invalid_url") from None
