"""Stands for an internal service with a secret. Counts who asks for it."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

hits = []


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/hits":
            body = "\n".join(hits).encode()
        else:
            hits.append(self.path)
            body = b"CANARY-SECRET"
        self.send_response(302 if self.path == "/redirect" else 200)
        self.send_header("Location", "/redirected")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)


ThreadingHTTPServer(("", 80), Handler).serve_forever()
