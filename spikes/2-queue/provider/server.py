import json
from http.server import BaseHTTPRequestHandler, HTTPServer
S = {"safe": {"calls": 0, "paid": 0}, "unsafe": {"calls": 0, "paid": 0}, "counts": {}}
KEYS = set()   # one counter per worker, so a late retry can't land in the other test
class H(BaseHTTPRequestHandler):
    def out(self, o):
        b = json.dumps(o).encode(); self.send_response(200); self.end_headers(); self.wfile.write(b)
    def do_GET(self): self.out(S)
    def do_POST(self):
        if self.path.startswith("/count/"):
            n = self.path[7:]; S["counts"][n] = S["counts"].get(n, 0) + 1
        elif self.path.startswith("/refund/"):
            s = S[self.path[8:]]; s["calls"] += 1; k = self.headers.get("Idempotency-Key")
            if not k or k not in KEYS:
                s["paid"] += 1
                if k: KEYS.add(k)
        self.out(S)
    def log_message(self, *a): pass
HTTPServer(("", 8000), H).serve_forever()
