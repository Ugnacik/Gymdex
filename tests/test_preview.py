from contextlib import closing
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from scripts.preview import preview


class PreviewTest(unittest.TestCase):
    def test_preview_edits_and_reminders_cannot_reach_the_source(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "original.sqlite3"
            with closing(sqlite3.connect(source)) as db:
                db.execute("CREATE TABLE sample AS SELECT 42 AS value")
            original = source.read_bytes()
            # Even a machine with Web Push installed must never schedule copied reminders.
            with patch("gymdex.server.push.available", return_value=True), preview(source, 0) as server:
                self.assertIsNone(server.push)
                self.assertNotEqual(server.db_path, source)
                with closing(sqlite3.connect(server.db_path)) as db, db:
                    self.assertEqual(db.execute("SELECT value FROM sample").fetchone(), (42,))
                    db.execute("UPDATE sample SET value = 99")
            self.assertFalse(server.db_path.exists())
            self.assertEqual(source.read_bytes(), original)
