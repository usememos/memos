#!/usr/bin/env python3
"""Mock OpenAI-compatible provider for the upgrade end-to-end test.

Usage: mock_ai.py PORT LOG_FILE

It answers model, chat, transcription and embedding requests under any path
prefix, and appends each request as a JSON line to LOG_FILE so a test can see
which path a provider endpoint was called on. Embeddings place a text on a few
fixed topic axes by the words it holds, so texts on one topic are close.
"""
import json, math, re, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(sys.argv[1])
LOG = sys.argv[2]

TOPICS = [
    {"recipe", "pasta", "dinner", "cook", "cooking", "kitchen", "food", "eat", "meal", "soup", "garlic", "tomato"},
    {"trip", "travel", "flight", "hotel", "airport", "vacation", "tokyo", "journey", "train", "passport"},
    {"bug", "deploy", "code", "server", "database", "release", "migration", "api", "crash", "debug"},
    {"run", "running", "workout", "gym", "exercise", "marathon", "fitness", "jog", "training"},
    {"book", "reading", "novel", "author", "chapter", "library", "read"},
]


def embed(text):
    words = set(re.findall(r"[a-z]+", text.lower()))
    vec = [float(len(words & t)) for t in TOPICS]
    vec.append(0.05 if any(vec) else 1.0)  # "none of the above" axis
    norm = math.sqrt(sum(v * v for v in vec)) or 1.0
    return [v / norm for v in vec]


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _log(self, body=""):
        with open(LOG, "a") as f:
            f.write(json.dumps({"method": self.command, "path": self.path, "auth": self.headers.get("Authorization", ""), "body": body[:300]}) + "\n")

    def _send(self, code, obj):
        data = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self._log()
        if self.path.split("?")[0].endswith("/models"):
            return self._send(200, {"object": "list", "data": [{"id": m, "object": "model", "owned_by": "mock"} for m in ["mock-embed", "mock-chat", "mock-whisper"]]})
        self._send(404, {"error": {"message": "not found: " + self.path, "type": "invalid_request_error"}})

    def do_POST(self):
        n = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(n)
        try:
            body = json.loads(raw)
        except Exception:
            body = {}
        self._log(raw[:300].decode("utf-8", "replace"))
        path = self.path.split("?")[0]
        if path.endswith("/embeddings"):
            inp = body.get("input", [])
            if isinstance(inp, str):
                inp = [inp]
            return self._send(200, {"object": "list", "model": body.get("model"), "data": [{"object": "embedding", "index": i, "embedding": embed(t)} for i, t in enumerate(inp)], "usage": {"prompt_tokens": 1, "total_tokens": 1}})
        if path.endswith("/chat/completions"):
            content = json.dumps({"tags": ["cooking"], "newTag": ""})
            return self._send(200, {"id": "c1", "object": "chat.completion", "model": body.get("model"), "choices": [{"index": 0, "finish_reason": "stop", "message": {"role": "assistant", "content": content}}], "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}})
        if path.endswith("/audio/transcriptions"):
            return self._send(200, {"text": "mock transcript"})
        self._send(404, {"error": {"message": "not found: " + self.path, "type": "invalid_request_error"}})


ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
