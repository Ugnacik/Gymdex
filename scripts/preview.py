"""Run a loopback preview on a disposable snapshot, including from a worktree."""
import argparse
from contextlib import contextmanager
from pathlib import Path
import sqlite3
import subprocess
import tempfile

from gymdex.server import GymdexServer

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, choices=range(9091, 9100), default=9091)
    parser.add_argument("--source", type=Path)
    args = parser.parse_args()
    source = args.source
    if source is None:
        common = subprocess.check_output(
            ["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], cwd=ROOT, text=True
        ).strip()
        source = Path(common).parent / "data/gymdex.sqlite3"
    with preview(source, args.port) as server:
        print(f"Preview at http://127.0.0.1:{args.port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


@contextmanager
def preview(source, port):
    with tempfile.TemporaryDirectory(prefix="gymdex-preview-") as directory:
        snapshot = Path(directory) / "preview.sqlite3"
        db = sqlite3.connect(source.resolve().as_uri() + "?mode=ro", uri=True)
        try:
            db.execute("VACUUM INTO ?", (str(snapshot),))
        finally:
            db.close()
        with GymdexServer(("127.0.0.1", port), snapshot, enable_push=False) as server:
            yield server


if __name__ == "__main__":
    main()
