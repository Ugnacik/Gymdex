import io
import json
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from types import SimpleNamespace

from gymdex import db, server


_NO_BODY = object()


class ApiTestCase(unittest.TestCase):
    """A fresh SQLite file shared by the test and its in-process HTTP requests."""

    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.path = Path(directory) / 'gymdex.sqlite3'
        self.connection = self.connect()
        db.initialize(self.connection)

    def connect(self):
        return self.enterContext(closing(db.connect(self.path)))

    def request(self, method, path, payload=_NO_BODY):
        # Look up the current handler even if the test reloaded the server.
        handler = object.__new__(server.GymdexHandler)
        handler.server = SimpleNamespace(db_path=self.path)
        handler.command = method
        handler.path = path
        # An absent body and an explicit JSON null exercise different paths.
        body = b'' if payload is _NO_BODY else json.dumps(payload).encode()
        handler.headers = {'Content-Length': str(len(body))}
        handler.rfile = io.BytesIO(body)
        handler.wfile = io.BytesIO()
        statuses = []
        handler.send_response = lambda status: statuses.append(int(status))
        handler.send_header = lambda name, value: None
        handler.end_headers = lambda: None
        getattr(handler, f'do_{method}')()
        status, = statuses
        return status, json.loads(handler.wfile.getvalue())
