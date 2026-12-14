# Tiny background-removal server for the hub. One request at a time (single thread), model u2netp loaded once.
# POST /remove with the image bytes as the body -> PNG with a transparent background. GET /health -> ok.
import os
from http.server import BaseHTTPRequestHandler, HTTPServer
from rembg import new_session, remove

MAX = 25 * 1024 * 1024
session = new_session(os.environ.get("REMBG_MODEL", "u2netp"))

class H(BaseHTTPRequestHandler):
    def _send(self, code, body=b"", ctype="text/plain"):
        self.send_response(code); self.send_header("Content-Type", ctype); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
    def do_GET(self):
        self._send(200, b"ok") if self.path == "/health" else self._send(404, b"not found")
    def do_POST(self):
        if self.path != "/remove": return self._send(404, b"not found")
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0 or n > MAX: return self._send(413, b"bad size")
        try:
            out = remove(self.rfile.read(n), session=session)
        except Exception as e:
            return self._send(500, str(e)[:200].encode())
        self._send(200, out, "image/png")
    def log_message(self, *a): pass

HTTPServer(("0.0.0.0", 7000), H).serve_forever()
