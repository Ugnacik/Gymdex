import io
import json
import tempfile
import unittest
from http import HTTPStatus
from pathlib import Path
from types import SimpleNamespace

from gymdex import db
from gymdex.server import GymdexHandler


class HttpSafetyTests(unittest.TestCase):
    """Safe checks for the HTTP surface: no login, body limits, path containment, headers."""

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.path = Path(self.directory.name) / "safety.sqlite3"
        self.connection = db.connect(self.path)
        db.initialize(self.connection)

    def tearDown(self):
        self.connection.close()
        self.directory.cleanup()

    def handler(self, method, url, *, body=b"", headers=None, json_payload=None):
        item = object.__new__(GymdexHandler)
        item.server = SimpleNamespace(db_path=self.path)
        item.command = method
        item.path = url
        if json_payload is not None:
            body = json.dumps(json_payload).encode()
        item.headers = {"Content-Length": str(len(body)), **(headers or {})}
        item.rfile = io.BytesIO(body)
        item.wfile = io.BytesIO()
        responses, header_map, errors = [], {}, []
        item.send_response = lambda status, *args, **kwargs: responses.append(int(status))
        item.send_header = lambda name, value: header_map.__setitem__(name, value)
        item.end_headers = lambda: None
        item.send_error = lambda status, *args, **kwargs: errors.append(int(status))
        json_replies = []
        item._json = lambda data, status=HTTPStatus.OK: json_replies.append((int(status), data))
        getattr(item, f"do_{method}")()
        return SimpleNamespace(
            status=responses[0] if responses else (errors[0] if errors else json_replies[0][0]),
            headers=header_map,
            body=item.wfile.getvalue(),
            errors=errors,
            json=json_replies[0] if json_replies else None,
        )

    def test_api_mutates_and_reads_without_a_session(self):
        created = self.handler("POST", "/api/gyms", json_payload={"name": "Garage"},
                               headers={"Authorization": "", "Cookie": ""})
        self.assertEqual(created.json[0], 201)
        started = self.handler("POST", "/api/workouts", json_payload={"gym_id": created.json[1]["id"]},
                               headers={"Authorization": "", "Cookie": ""})
        self.assertEqual(started.json[0], 201)
        bootstrap = self.handler("GET", "/api/bootstrap", headers={"Authorization": "", "Cookie": ""})
        self.assertEqual(bootstrap.json[0], 200)
        self.assertEqual([gym["name"] for gym in bootstrap.json[1]["gyms"]], ["Garage"])
        self.assertEqual(bootstrap.json[1]["active_workout"]["id"], started.json[1]["id"])
        export = self.handler("GET", "/api/export/workouts.csv")
        self.assertEqual(export.status, 200)
        self.assertIn(b"Garage", export.body)

    def test_json_bodies_over_16kib_and_invalid_lengths_are_refused(self):
        oversized = self.handler("POST", "/api/gyms", body=b"{}", headers={"Content-Length": "16385"})
        self.assertEqual(oversized.json[0], 400)
        self.assertEqual(self.connection.execute("SELECT COUNT(*) FROM gyms").fetchone()[0], 0)
        invalid = self.handler("POST", "/api/gyms", body=b"{}", headers={"Content-Length": "nope"})
        self.assertEqual(invalid.json[0], 400)

    def test_static_paths_cannot_leave_the_static_directory(self):
        for url in ("/../AGENTS.md", "/fonts/../../AGENTS.md", "/../gymdex/server.py",
                    "/static/../gymdex/db.py"):
            with self.subTest(url=url):
                result = self.handler("GET", url)
                self.assertEqual(result.errors, [404])
                self.assertEqual(result.body, b"")

    def test_static_pages_send_csp_and_framing_headers(self):
        result = self.handler("GET", "/")
        self.assertEqual(result.status, 200)
        self.assertIn("default-src 'self'", result.headers["Content-Security-Policy"])
        self.assertIn("frame-ancestors 'none'", result.headers["Content-Security-Policy"])
        self.assertEqual(result.headers["X-Frame-Options"], "DENY")
        self.assertEqual(result.headers["X-Content-Type-Options"], "nosniff")
        self.assertEqual(result.headers["Referrer-Policy"], "no-referrer")
        self.assertIn(b"<html", result.body.lower())
        self.assertNotIn(b"AGENTS.md", result.body)

    def test_json_api_omits_the_static_content_security_policy(self):
        item = object.__new__(GymdexHandler)
        item.server = SimpleNamespace(db_path=self.path)
        item.path = "/api/bootstrap"
        item.wfile = io.BytesIO()
        headers = {}
        item.send_response = lambda status, *args, **kwargs: None
        item.send_header = lambda name, value: headers.__setitem__(name, value)
        item.end_headers = lambda: None
        item.do_GET()
        self.assertEqual(headers["Content-Type"], "application/json; charset=utf-8")
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertNotIn("Content-Security-Policy", headers)
        self.assertNotIn("X-Frame-Options", headers)


if __name__ == "__main__":
    unittest.main()
