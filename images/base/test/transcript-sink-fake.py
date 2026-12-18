"""A stand-in transcript-sink for transcript-push-loop.test.sh.

Implements cbundy/network ai/transcript-sink/PROTOCOL.md v1 over plain HTTP
on 127.0.0.1, storing files under <store>/<machine>/<tool>/<path> (one source).

Usage: python3 -I transcript-sink-fake.py <store> <token> <port file> <log>

Knobs, read on every request (files next to the store):
  <store>.stale.json   {"<machine>/<tool>/<path>": size}: sizes the listing
                       reports instead of the real ones, to force a 409.
  <store>.fail         present: every request gets 503.
The log gets one line per request: METHOD PATH OFFSET AUTH-OK.
"""
import json, os, re, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

STORE, TOKEN, PORT_FILE, LOG = sys.argv[1:5]
SEG = re.compile(r"^[A-Za-z0-9_@+=-][A-Za-z0-9._@+=-]{0,254}$")
MACHINE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,62}$")
MAX = 16 * 1024 * 1024


def valid_path(p):
    segs = p.split("/")
    return p.endswith(".jsonl") and 1 <= len(segs) <= 8 and all(SEG.match(s) for s in segs)


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def note(self, offset=""):
        ok = self.headers.get("Authorization") == f"Bearer {TOKEN}"
        with open(LOG, "a") as f:
            f.write(f"{self.command} {self.path} {offset} {'auth' if ok else 'noauth'}\n")
        return ok

    def reply(self, code, offset=None, body=None):
        self.send_response(code)
        if offset is not None:
            self.send_header("Upload-Offset", str(offset))
        data = json.dumps(body).encode() if body is not None else b""
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        if data and self.command != "HEAD":
            self.wfile.write(data)

    def target(self, kind):
        parts = self.path.split("/", 5)  # '', v1, kind, machine, tool, path
        if len(parts) < 5 or parts[1] != "v1" or parts[2] != kind:
            return None
        machine, tool = parts[3], parts[4]
        rest = parts[5] if len(parts) > 5 else ""
        if not MACHINE.match(machine) or tool not in ("claude", "codex"):
            return None
        return machine, tool, rest

    def common(self, kind, offset=""):
        if not self.note(offset):
            self.reply(401)
            return None
        if os.path.exists(STORE + ".fail"):
            self.reply(503)
            return None
        t = self.target(kind)
        if t is None or (kind == "files" and not valid_path(t[2])):
            self.reply(400)
            return None
        return t

    def do_GET(self):
        t = self.common("sizes")
        if t is None:
            return
        machine, tool, _ = t
        root = os.path.join(STORE, machine, tool)
        files = {}
        for d, _, names in os.walk(root):
            for n in names:
                full = os.path.join(d, n)
                files[os.path.relpath(full, root)] = os.path.getsize(full)
        try:
            stale = json.load(open(STORE + ".stale.json"))
        except OSError:
            stale = {}
        for k, v in stale.items():
            m, tl, p = k.split("/", 2)
            if (m, tl) == (machine, tool):
                files[p] = v
        self.reply(200, body={"files": files})

    def do_HEAD(self):
        t = self.common("files")
        if t is None:
            return
        full = os.path.join(STORE, *t)
        if os.path.exists(full):
            self.reply(200, offset=os.path.getsize(full))
        else:
            self.reply(404, offset=0)

    def do_PATCH(self):
        offset = self.headers.get("Upload-Offset", "")
        t = self.common("files", offset)
        if t is None:
            return
        length = int(self.headers.get("Content-Length", "0"))
        if length > MAX:
            self.reply(413)
            return
        body = self.rfile.read(length)
        if not offset.isdigit():
            self.reply(400)
            return
        full = os.path.join(STORE, *t)
        have = os.path.getsize(full) if os.path.exists(full) else 0
        if have != int(offset):
            self.reply(409, offset=have)
            return
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, "ab") as f:
            f.write(body)
        self.reply(204, offset=have + len(body))


srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
with open(PORT_FILE + ".tmp", "w") as f:
    f.write(str(srv.server_address[1]))
os.rename(PORT_FILE + ".tmp", PORT_FILE)
srv.serve_forever()
