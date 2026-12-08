# Architecture

Gymdex is a personal workout log: one Python process, one SQLite file, and a
vanilla JavaScript page the phone loads over Tailscale.

## Process

`python3 -m gymdex.server` starts a stdlib `ThreadingHTTPServer` bound to
`127.0.0.1:8080` by default (`--host`, `--port`). `GYMDEX_DB_PATH` chooses the
database; without it the server uses `data/gymdex.sqlite3`. Schema migrations
and the starter exercise catalog run at startup in `gymdex/db.py`.

`gymdex/server.py` serves JSON under `/api/` and files from `static/`. The
client is ES modules with no bundler. `static/sw.js` caches the app shell so
the phone can reopen offline after one HTTPS visit.

## Data

Workouts, gyms, exercise configurations, routines, and the catalog live in
SQLite. Domain terms are in [CONTEXT.md](../CONTEXT.md). Product decisions
that the code cannot carry well are in [docs/adr/](adr/).

The phone logs sets without waiting for the server. Structural changes sit in
an outbox (`static/outbox.mjs`) and replay in order. The server remains
authoritative.

## Notifications and backups

Web Push reminders use the optional `cryptography` package and a VAPID key
beside the database (`gymdex/push.py`). Without the package the rest of the
app runs as before.

`python3 -m gymdex.backup` snapshots the database with SQLite's backup API.
systemd user units in `deploy/` run that on the Pi and receive copies on a
second machine. Setup steps are in the README.

## Layout

- `gymdex/` server package (`server.py` HTTP, `db.py` SQLite)
- `static/` web app, service worker, and self-hosted fonts
- `tests/` Python `unittest` modules, Node tests for the client, Playwright smoke test
- `deploy/` systemd units for the Raspberry Pi and backups
