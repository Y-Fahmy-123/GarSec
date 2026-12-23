from http.server import BaseHTTPRequestHandler, HTTPServer
class H(BaseHTTPRequestHandler):
    def do_GET(self):
        print("HIT", self.path, flush=True)
        if self.path == "/slow": 
            import time; time.sleep(60)
        self.send_response(302 if self.path == "/redirect" else 200)
        if self.path == "/redirect": self.send_header("Location", "/redirected")
        self.send_header("Access-Control-Allow-Origin", "*"); self.end_headers(); self.wfile.write(b"CANARY-SECRET")
    def log_message(self, *a): pass
from http.server import ThreadingHTTPServer
ThreadingHTTPServer(("", 80), H).serve_forever()
