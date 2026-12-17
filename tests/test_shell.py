"""Check the offline release against the files actually shipped."""
import json
import os
from pathlib import Path
import re
import subprocess
import unittest

ROOT = Path(__file__).resolve().parents[1]
STATIC = ROOT / "static"


class OfflineRelease(unittest.TestCase):
    def test_shell_assets(self):
        worker = (STATIC / "sw.js").read_text()
        shell = json.loads(re.search(r"const SHELL\s*=\s*(\[.*?\]);", worker, re.S)[1])
        assets = ["/" + path.relative_to(STATIC).as_posix()
                  for path in STATIC.rglob("*") if path.is_file()
                  and path.name not in {"sw.js", "Geist-OFL.txt"}]
        self.assertCountEqual(shell, ["/", *assets])

    @unittest.skipUnless(os.getenv("GYMDEX_BASE"), "release comparison needs a base commit")
    def test_new_shell_key(self):
        def git(*args):
            return subprocess.check_output(["git", *args], cwd=ROOT, text=True)

        base = os.environ["GYMDEX_BASE"]
        if not git("diff", "--name-only", base, "--", "static"):
            return

        def key(source):
            return re.search(r'const CACHE\s*=\s*"gymdex-shell-([^"]+)";', source)[1]

        self.assertNotEqual(key(git("show", f"{base}:static/sw.js")),
                            key((STATIC / "sw.js").read_text()), "Change the offline cache key")
